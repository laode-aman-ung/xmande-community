import { useCallback, useEffect, useRef, useState } from "react";
import { type AuthSession, type ContactItem, fetchIceServers, listContacts, openCallSocket } from "../lib/api";

interface Props {
  session: AuthSession;
}

interface RosterEntry {
  user_id: number;
  username: string;
}

interface SignalMessage {
  type: "roster" | "peer-joined" | "peer-left" | "offer" | "answer" | "candidate";
  participants?: RosterEntry[];
  user_id?: number;
  username?: string;
  to_user_id?: number;
  from_user_id?: number;
  from?: string;
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

interface Peer {
  userId: number;
  username: string;
  pc: RTCPeerConnection;
  stream: MediaStream | null;
}

const ICE_SERVERS: RTCIceServer[] = [{ urls: "stun:stun.l.google.com:19302" }];

export default function MeetingView({ session }: Props) {
  const [contacts, setContacts] = useState<ContactItem[] | null>(null);
  const [room, setRoom] = useState("");
  const [joined, setJoined] = useState(false);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [sharingScreen, setSharingScreen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [, bump] = useState(0);

  const wsRef = useRef<WebSocket | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const iceServersRef = useRef<RTCIceServer[]>(ICE_SERVERS);
  const cameraTrackRef = useRef<MediaStreamTrack | null>(null);
  const peersRef = useRef<Map<number, Peer>>(new Map());
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const contactUsernamesRef = useRef<Set<string>>(new Set());

  const refreshContacts = useCallback(async () => {
    try {
      const list = await listContacts(session.token);
      setContacts(list);
      contactUsernamesRef.current = new Set(list.map((c) => c.username));
    } catch {
      setContacts([]);
    }
  }, [session.token]);

  useEffect(() => {
    void refreshContacts();
  }, [refreshContacts]);

  function forceRender() {
    bump((n) => n + 1);
  }

  function createPeerConnection(userId: number, username: string): RTCPeerConnection {
    const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
    const peer: Peer = { userId, username, pc, stream: null };
    peersRef.current.set(userId, peer);

    const local = localStreamRef.current;
    if (local) for (const track of local.getTracks()) pc.addTrack(track, local);

    pc.ontrack = (ev) => {
      peer.stream = ev.streams[0];
      forceRender();
    };
    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        wsRef.current?.send(
          JSON.stringify({ type: "candidate", to_user_id: userId, candidate: ev.candidate.toJSON() }),
        );
      }
    };
    return pc;
  }

  async function join() {
    if (!room.trim() || joined) return;
    if ((contacts ?? []).length === 0) {
      setNotice("No contacts in XMANDE Contacts yet. Add a contact first to host a Meeting.");
      return;
    }
    setNotice(null);
    iceServersRef.current = await fetchIceServers(session.token);
    const localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    localStreamRef.current = localStream;
    cameraTrackRef.current = localStream.getVideoTracks()[0] ?? null;
    if (localVideoRef.current) localVideoRef.current.srcObject = localStream;

    const ws = openCallSocket(session.token, room.trim());
    wsRef.current = ws;

    ws.onmessage = async (ev) => {
      const msg = JSON.parse(ev.data as string) as SignalMessage;

      if (msg.type === "roster" && msg.participants) {
        for (const p of msg.participants) {
          if (!contactUsernamesRef.current.has(p.username)) {
            setNotice(`Participant "${p.username}" ignored because they are not in XMANDE Contacts.`);
            continue;
          }
          const pc = createPeerConnection(p.user_id, p.username);
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          ws.send(JSON.stringify({ type: "offer", to_user_id: p.user_id, sdp: offer }));
        }
        forceRender();
      } else if (msg.type === "peer-joined" && msg.user_id !== undefined && msg.username) {
        if (!contactUsernamesRef.current.has(msg.username)) {
          setNotice(`Participant "${msg.username}" ignored because they are not in XMANDE Contacts.`);
          return;
        }
        // Wait for their offer; nothing to do yet, but ensure a tile shows up once connected.
        forceRender();
      } else if (msg.type === "peer-left" && msg.user_id !== undefined) {
        peersRef.current.get(msg.user_id)?.pc.close();
        peersRef.current.delete(msg.user_id);
        forceRender();
      } else if (msg.type === "offer" && msg.sdp && msg.from_user_id !== undefined) {
        const sender = msg.from ?? "";
        if (!sender || !contactUsernamesRef.current.has(sender)) {
          setNotice(`Offer from "${sender || msg.from_user_id}" rejected because they are not in XMANDE Contacts.`);
          return;
        }
        const pc =
          peersRef.current.get(msg.from_user_id)?.pc ??
          createPeerConnection(msg.from_user_id, sender);
        await pc.setRemoteDescription(msg.sdp);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        ws.send(JSON.stringify({ type: "answer", to_user_id: msg.from_user_id, sdp: answer }));
        forceRender();
      } else if (msg.type === "answer" && msg.sdp && msg.from_user_id !== undefined) {
        await peersRef.current.get(msg.from_user_id)?.pc.setRemoteDescription(msg.sdp);
      } else if (msg.type === "candidate" && msg.candidate && msg.from_user_id !== undefined) {
        await peersRef.current.get(msg.from_user_id)?.pc.addIceCandidate(msg.candidate);
      }
    };

    setJoined(true);
  }

  function leave() {
    for (const peer of peersRef.current.values()) peer.pc.close();
    peersRef.current.clear();
    wsRef.current?.close();
    wsRef.current = null;
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    setJoined(false);
    setSharingScreen(false);
    forceRender();
  }

  function toggleMic() {
    const track = localStreamRef.current?.getAudioTracks()[0];
    if (track) {
      track.enabled = !track.enabled;
      setMicOn(track.enabled);
    }
  }

  function toggleCam() {
    const track = localStreamRef.current?.getVideoTracks()[0];
    if (track) {
      track.enabled = !track.enabled;
      setCamOn(track.enabled);
    }
  }

  async function toggleScreenShare() {
    if (sharingScreen) {
      const cam = cameraTrackRef.current;
      if (cam) {
        for (const peer of peersRef.current.values()) {
          const sender = peer.pc.getSenders().find((s) => s.track?.kind === "video");
          void sender?.replaceTrack(cam);
        }
        if (localVideoRef.current) localVideoRef.current.srcObject = localStreamRef.current;
      }
      setSharingScreen(false);
      return;
    }

    const displayStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
    const screenTrack = displayStream.getVideoTracks()[0];
    for (const peer of peersRef.current.values()) {
      const sender = peer.pc.getSenders().find((s) => s.track?.kind === "video");
      void sender?.replaceTrack(screenTrack);
    }
    if (localVideoRef.current) localVideoRef.current.srcObject = displayStream;
    screenTrack.onended = () => void toggleScreenShare();
    setSharingScreen(true);
  }

  const peers = Array.from(peersRef.current.values());
  const contactList = contacts ?? [];

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", gap: 12 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexShrink: 0, flexWrap: "wrap" }}>
        <input
          placeholder="Meeting room name..."
          value={room}
          onChange={(e) => setRoom(e.target.value)}
          disabled={joined || contactList.length === 0}
        />
        <button onClick={() => void refreshContacts()} disabled={joined} title="Reload contacts list" aria-label="Refresh contacts">
          ↻
        </button>
        <button onClick={join} disabled={joined || !room.trim() || contactList.length === 0}>
          Join
        </button>
        <button onClick={leave} disabled={!joined}>
          Leave
        </button>
        <button onClick={toggleMic} disabled={!joined}>
          {micOn ? "Mute" : "Unmute"}
        </button>
        <button onClick={toggleCam} disabled={!joined}>
          {camOn ? "Camera off" : "Camera on"}
        </button>
        <button onClick={() => void toggleScreenShare()} disabled={!joined}>
          {sharingScreen ? "Stop sharing" : "Share screen"}
        </button>
        <span style={{ fontSize: 12, color: "var(--x-text-2)" }}>{joined ? `${peers.length + 1} in meeting` : "not joined"}</span>
      </div>
      {contacts !== null && contactList.length === 0 && (
        <p style={{ fontSize: 12, color: "var(--x-muted)", margin: 0 }}>
          Add a contact in the <b>Contacts</b> app first to host a Meeting (only saved contacts can connect).
        </p>
      )}
      {notice && <p style={{ fontSize: 12, color: "var(--x-danger)", margin: 0 }}>{notice}</p>}

      <div style={{ flex: 1, minHeight: 0, overflow: "auto", display: "flex", flexWrap: "wrap", gap: 12, alignContent: "flex-start" }}>
        {joined && (
          <div style={{ width: 280 }}>
            <video ref={localVideoRef} autoPlay muted playsInline style={{ width: "100%", background: "var(--x-l0)", borderRadius: 8 }} />
            <div style={{ fontSize: 12, color: "var(--x-text-2)", textAlign: "center" }}>{session.username} (you)</div>
          </div>
        )}
        {peers.map((p) => (
          <div key={p.userId} style={{ width: 280 }}>
            <video
              autoPlay
              playsInline
              ref={(el) => {
                if (el) el.srcObject = p.stream;
              }}
              style={{ width: "100%", background: "var(--x-l0)", borderRadius: 8 }}
            />
            <div style={{ fontSize: 12, color: "var(--x-text-2)", textAlign: "center" }}>{p.username}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
