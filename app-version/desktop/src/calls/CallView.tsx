import { useCallback, useEffect, useRef, useState } from "react";
import { type AuthSession, type ContactItem, fetchIceServers, listContacts, openCallSocket } from "../lib/api";

interface Props {
  session: AuthSession;
  initialPeer?: string | null;
}

interface SignalMessage {
  type: "offer" | "answer" | "candidate";
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
  from?: string;
}

type CallStatus = "idle" | "connecting" | "in-call";

export default function CallView({ session, initialPeer }: Props) {
  const [contacts, setContacts] = useState<ContactItem[] | null>(null);
  const [peer, setPeer] = useState(initialPeer ?? "");
  const [status, setStatus] = useState<CallStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const refreshContacts = useCallback(async () => {
    try {
      const list = await listContacts(session.token);
      setContacts(list);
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
    if (initialPeer) setPeer(initialPeer);
  }, [initialPeer]);

  async function join() {
    const target = peer.trim();
    if (!target || status !== "idle") return;
    if (!(contacts ?? []).some((c) => c.username === target)) {
      setError(`"${target}" is not in XMANDE Contacts.`);
      return;
    }
    setError(null);
    const roomId = [session.username, target].sort().join(":");
    const iceServers = await fetchIceServers(session.token);
    const ws = openCallSocket(session.token, roomId);
    const pc = new RTCPeerConnection({ iceServers });
    pcRef.current = pc;
    wsRef.current = ws;

    const localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    if (localVideoRef.current) localVideoRef.current.srcObject = localStream;
    for (const track of localStream.getTracks()) pc.addTrack(track, localStream);

    pc.ontrack = (ev) => {
      if (remoteVideoRef.current) remoteVideoRef.current.srcObject = ev.streams[0];
    };
    pc.onicecandidate = (ev) => {
      if (ev.candidate) ws.send(JSON.stringify({ type: "candidate", candidate: ev.candidate.toJSON() }));
    };

    ws.onmessage = async (ev) => {
      const msg = JSON.parse(ev.data as string) as SignalMessage;
      if (msg.type === "offer" && msg.sdp) {
        await pc.setRemoteDescription(msg.sdp);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        ws.send(JSON.stringify({ type: "answer", sdp: answer }));
        setStatus("in-call");
      } else if (msg.type === "answer" && msg.sdp) {
        await pc.setRemoteDescription(msg.sdp);
        setStatus("in-call");
      } else if (msg.type === "candidate" && msg.candidate) {
        await pc.addIceCandidate(msg.candidate);
      }
    };

    setStatus("connecting");
  }

  async function call() {
    const pc = pcRef.current;
    const ws = wsRef.current;
    if (!pc || !ws) return;
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    ws.send(JSON.stringify({ type: "offer", sdp: offer }));
  }

  function hangUp() {
    pcRef.current?.close();
    wsRef.current?.close();
    pcRef.current = null;
    wsRef.current = null;
    setStatus("idle");
  }

  const contactList = contacts ?? [];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 700 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <select
          value={peer}
          onChange={(e) => setPeer(e.target.value)}
          disabled={status !== "idle" || contactList.length === 0}
          style={{ minWidth: 220 }}
          aria-label="Select contact to call"
        >
          {contacts === null && <option value="">Loading contacts…</option>}
          {contacts !== null && contactList.length === 0 && <option value="">No contacts yet</option>}
          {contactList.map((c) => (
            <option key={c.id} value={c.username}>
              {c.display_name} (@{c.username})
            </option>
          ))}
        </select>
        <button
          onClick={() => void refreshContacts()}
          disabled={status !== "idle"}
          title="Reload contacts list"
          aria-label="Refresh contacts"
        >
          ↻
        </button>
        <button onClick={join} disabled={status !== "idle" || !peer || contactList.length === 0}>
          Join room
        </button>
        <button onClick={call} disabled={status === "idle"}>
          Call
        </button>
        <button onClick={hangUp} disabled={status === "idle"}>
          Hang up
        </button>
        <span>status: {status}</span>
      </div>
      {contacts !== null && contactList.length === 0 && (
        <p style={{ fontSize: 12, color: "var(--x-muted)", margin: 0 }}>
          Add a contact in the <b>Contacts</b> app first to place a Call.
        </p>
      )}
      {error && <p style={{ color: "var(--x-danger)", margin: 0 }}>{error}</p>}
      <div style={{ display: "flex", gap: 12 }}>
        <video ref={localVideoRef} autoPlay muted playsInline style={{ width: 300, background: "var(--x-l0)" }} />
        <video ref={remoteVideoRef} autoPlay playsInline style={{ width: 300, background: "var(--x-l0)" }} />
      </div>
    </div>
  );
}
