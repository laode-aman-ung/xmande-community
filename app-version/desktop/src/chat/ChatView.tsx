import { useCallback, useEffect, useRef, useState } from "react";
import MarkdownText from "../components/MarkdownText";
import {
  type AuthSession,
  type ChatEnvelope,
  type ContactItem,
  fetchChatHistory,
  listContacts,
  openChatSocket,
} from "../lib/api";

interface Props {
  session: AuthSession;
  initialPeer?: string | null;
}

export default function ChatView({ session, initialPeer }: Props) {
  const [contacts, setContacts] = useState<ContactItem[] | null>(null);
  const [peer, setPeer] = useState(initialPeer ?? "");
  const [connectedPeer, setConnectedPeer] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatEnvelope[]>([]);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const contactUsernamesRef = useRef<Set<string>>(new Set());

  const refreshContacts = useCallback(async () => {
    try {
      const list = await listContacts(session.token);
      setContacts(list);
      contactUsernamesRef.current = new Set(list.map((c) => c.username));
      setPeer((prev) => {
        if (prev && list.some((c) => c.username === prev)) return prev;
        return list[0]?.username ?? "";
      });
    } catch (err) {
      setContacts([]);
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [session.token]);

  useEffect(() => {
    void refreshContacts();
  }, [refreshContacts]);

  useEffect(() => {
    const ws = openChatSocket(session.token);
    ws.onmessage = (ev) => {
      const data = JSON.parse(ev.data as string) as ChatEnvelope;
      if (data.type !== "message") return;
      if (!data.from || (data.from !== session.username && !contactUsernamesRef.current.has(data.from))) return;
      setMessages((prev) => (prev.some((m) => m.id === data.id) ? prev : [...prev, data]));
    };
    wsRef.current = ws;
    return () => ws.close();
  }, [session.token, session.username]);

  const openChatWith = useCallback(
    async (username: string) => {
      const target = username.trim();
      if (!target) return;
      if (!contactUsernamesRef.current.has(target)) {
        setError(`"${target}" is not in XMANDE Contacts.`);
        setConnectedPeer(null);
        return;
      }
      setError(null);
      setConnectedPeer(target);
      setMessages(await fetchChatHistory(session.token, target));
    },
    [session.token],
  );

  useEffect(() => {
    if (initialPeer && contacts !== null) {
      setPeer(initialPeer);
      void openChatWith(initialPeer);
    }
  }, [initialPeer, contacts, openChatWith]);

  function sendMessage() {
    const content = draft.trim();
    if (!content || !connectedPeer || !wsRef.current) return;
    if (!contactUsernamesRef.current.has(connectedPeer)) {
      setError(`"${connectedPeer}" is not in XMANDE Contacts.`);
      return;
    }
    wsRef.current.send(JSON.stringify({ to: connectedPeer, content }));
    setDraft("");
  }

  const visible = messages.filter((m) => m.from === connectedPeer || m.to === connectedPeer);
  const contactList = contacts ?? [];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 600 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <select
          value={peer}
          onChange={(e) => setPeer(e.target.value)}
          disabled={contactList.length === 0}
          style={{ flex: 1 }}
          aria-label="Select contact"
        >
          {contacts === null && <option value="">Loading contacts…</option>}
          {contacts !== null && contactList.length === 0 && <option value="">No contacts yet</option>}
          {contactList.map((c) => (
            <option key={c.id} value={c.username}>
              {c.display_name} (@{c.username})
            </option>
          ))}
        </select>
        <button onClick={() => void refreshContacts()} title="Reload contacts list" aria-label="Refresh contacts">
          ↻
        </button>
        <button onClick={() => void openChatWith(peer)} disabled={!peer || contactList.length === 0}>
          Open message
        </button>
      </div>

      {contacts !== null && contactList.length === 0 && (
        <p style={{ fontSize: 12, color: "var(--x-muted)", margin: 0 }}>
          Add a contact in the <b>Contacts</b> app first to send a Message.
        </p>
      )}
      {error && <p style={{ color: "var(--x-danger)", margin: 0 }}>{error}</p>}

      {connectedPeer && (
        <>
          <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 400, overflow: "auto" }}>
            {visible.map((m) => (
              <div key={m.id} style={{ alignSelf: m.from === session.username ? "flex-end" : "flex-start" }}>
                <b>{m.from}:</b>
                <MarkdownText text={m.content ?? ""} style={{ display: "inline-block", marginLeft: 6 }} />
              </div>
            ))}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <input
              style={{ flex: 1 }}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && sendMessage()}
              placeholder={`Message ${connectedPeer}...`}
            />
            <button onClick={sendMessage}>Send</button>
          </div>
        </>
      )}
    </div>
  );
}
