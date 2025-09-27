import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

const VideoWebRtc = () => {
  const [roomIdInput, setRoomIdInput] = useState("");
  const [status, setStatus] = useState("Join a room to get started.");
  const [canStartCall, setCanStartCall] = useState(false);
  const [canHangUp, setCanHangUp] = useState(false);
  const [availableRooms, setAvailableRooms] = useState([]);
  const [roomsLoading, setRoomsLoading] = useState(false);
  const [initialRoomId] = useState(() => {
    if (typeof window === "undefined") return "";
    const params = new URLSearchParams(window.location.search);
    return params.get("room") || params.get("roomId") || "";
  });

  const navigate = useNavigate();
  const localVideoRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const wsRef = useRef(null);
  const pcRef = useRef(null);
  const localStreamRef = useRef(null);
  const roomRef = useRef("");
  const joinPendingRef = useRef(false);
  const pendingCandidatesRef = useRef([]);
  const readySentRef = useRef(false);
  const isPrimaryRef = useRef(false);
  const isMakingOfferRef = useRef(false);
  const hasLocalOfferRef = useRef(false);

  const logStatus = useCallback((message) => {
    setStatus(message);
  }, []);

  useEffect(() => {
    let cancelled = false;

    const loadAssignedRooms = async () => {
      if (typeof window === "undefined") return;
      setRoomsLoading(true);

      try {
        const userResponse = await fetch("http://localhost:3000/user/me", {
          credentials: "include",
        });
        if (!userResponse.ok) {
          throw new Error("Unable to load authenticated user");
        }
        const userPayload = await userResponse.json();
        const userId = userPayload?.user?.id;
        if (!userId) {
          throw new Error("Authenticated user is missing an id");
        }

        const scheduleResponse = await fetch(
          `http://localhost:3000/schedule/user/${userId}`,
          { credentials: "include" }
        );
        if (!scheduleResponse.ok) {
          throw new Error("Unable to load scheduled lessons");
        }
        const schedulePayload = await scheduleResponse.json();
        const lessons = Array.isArray(schedulePayload?.data)
          ? schedulePayload.data
          : [];

        const normalizedRooms = lessons
          .flatMap((entry) =>
            (entry.slots || []).map((slot) => {
              const parts = [
                slot?.lesson?.name,
                slot?.date,
                slot?.time,
              ].filter(Boolean);
              return {
                id: slot?._id,
                label: parts.length > 0 ? parts.join(" • ") : `Room ${slot?._id}`,
              };
            })
          )
          .filter((room) => Boolean(room.id));

        if (cancelled) return;

        const deduped = [];
        const seen = new Set();
        for (const room of normalizedRooms) {
          if (seen.has(room.id)) continue;
          seen.add(room.id);
          deduped.push(room);
        }

        if (initialRoomId && !seen.has(initialRoomId)) {
          deduped.unshift({ id: initialRoomId, label: `Room ${initialRoomId}` });
        }

        setAvailableRooms(deduped);

        const presetRoom = deduped.find((room) => room.id === initialRoomId)
          ? initialRoomId
          : deduped[0]?.id || "";

        setRoomIdInput(presetRoom);

        if (!presetRoom && !roomRef.current) {
          logStatus("No scheduled lessons available to join.");
        } else if (presetRoom && !roomRef.current) {
          logStatus("Select Join to enter your scheduled lesson.");
        }
      } catch (error) {
        if (cancelled) return;
        console.error("Failed to load assigned lessons", error);
        setAvailableRooms([]);
        setRoomIdInput(initialRoomId || "");
        if (!roomRef.current) {
          logStatus("Unable to load assigned lessons.");
        }
      } finally {
        if (!cancelled) {
          setRoomsLoading(false);
        }
      }
    };

    loadAssignedRooms();

    return () => {
      cancelled = true;
    };
  }, [initialRoomId, logStatus]);

  const signalingUrl = useMemo(() => {
    if (typeof window === "undefined") return "";
    if (process.env.REACT_APP_SIGNALING_URL) {
      return process.env.REACT_APP_SIGNALING_URL;
    }

    const { protocol, hostname, port } = window.location;
    const wsProtocol = protocol === "https:" ? "wss" : "ws";

    const preferredPort = process.env.REACT_APP_SIGNALING_PORT;
    if (preferredPort) {
      return `${wsProtocol}://${hostname}:${preferredPort}`;
    }

    const devPorts = new Set(["3000", "3001", "5173", "4173", "8080"]);
    const targetPort = !port || devPorts.has(port) ? "3883" : port;
    return `${wsProtocol}://${hostname}${targetPort ? `:${targetPort}` : ""}`;
  }, []);

  const ensureLocalMedia = useCallback(async () => {
    const existingStream = localStreamRef.current;
    if (existingStream) {
      const hasLiveTracks = existingStream.getTracks().some((track) => track.readyState === "live");
      if (hasLiveTracks) {
        if (localVideoRef.current && localVideoRef.current.srcObject !== existingStream) {
          localVideoRef.current.srcObject = existingStream;
        }
        return existingStream;
      }
      existingStream.getTracks().forEach((track) => track.stop());
      localStreamRef.current = null;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      localStreamRef.current = stream;
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
      }
      return stream;
    } catch (error) {
      console.error("Unable to access local media", error);
      logStatus("Camera and microphone permission is required.");
      throw error;
    }
  }, [logStatus]);

  const sendMessage = useCallback((type, payload = {}) => {
    const ws = wsRef.current;
    const currentRoom = roomRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !currentRoom) return;

    const base = { type, roomId: currentRoom };
    const message = type === "signal" ? { ...base, data: payload } : { ...base, ...payload };

    try {
      ws.send(JSON.stringify(message));
    } catch (error) {
      console.warn("Failed to send signaling message", error);
    }
  }, []);

  const endCall = useCallback(() => {
    const pc = pcRef.current;
    if (pc) {
      pc.getSenders().forEach((sender) => {
        if (sender.track) {
          sender.track.stop();
        }
      });
      pc.close();
    }
    pcRef.current = null;

    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = null;
    }

    pendingCandidatesRef.current = [];
    readySentRef.current = false;
    isMakingOfferRef.current = false;
    hasLocalOfferRef.current = false;

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => track.stop());
      localStreamRef.current = null;
    }

    setCanHangUp(false);
    setCanStartCall(false);
  }, []);

  const addLocalTracks = useCallback(() => {
    const pc = pcRef.current;
    const stream = localStreamRef.current;
    if (!pc || !stream) return;

    const existingTrackIds = new Set(
      pc
        .getSenders()
        .map((sender) => sender.track)
        .filter(Boolean)
        .map((track) => track.id)
    );

    stream.getTracks().forEach((track) => {
      if (!existingTrackIds.has(track.id)) {
        pc.addTrack(track, stream);
      }
    });
  }, []);

  const flushPendingCandidates = useCallback(async () => {
    const pc = pcRef.current;
    if (!pc || pendingCandidatesRef.current.length === 0) return;

    const queued = pendingCandidatesRef.current.splice(0, pendingCandidatesRef.current.length);
    for (const candidate of queued) {
      try {
        await pc.addIceCandidate(candidate);
      } catch (error) {
        console.warn("Error flushing queued ICE candidate", error);
      }
    }
  }, []);

  const createPeerConnection = useCallback(() => {
    if (pcRef.current) return pcRef.current;

    const pc = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
    });

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        sendMessage("signal", { kind: "ice-candidate", candidate: event.candidate });
      }
    };

    pc.ontrack = (event) => {
      if (remoteVideoRef.current) {
        remoteVideoRef.current.srcObject = event.streams[0];
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") {
        logStatus("Peers connected.");
      }
      if (["failed", "disconnected", "closed"].includes(pc.connectionState)) {
        logStatus("Peer connection closed.");
        endCall();
      }
    };

    pcRef.current = pc;
    return pc;
  }, [endCall, logStatus, sendMessage]);

  const startCall = useCallback(async () => {
    if (isMakingOfferRef.current) return;
    isMakingOfferRef.current = true;

    try {
      if (hasLocalOfferRef.current) {
        logStatus("Offer already sent. Waiting for peer response...");
        return;
      }

      await ensureLocalMedia();
      const pc = createPeerConnection();
      addLocalTracks();

      if (pc.signalingState !== "stable") {
        logStatus("Re-negotiation in progress. Please wait...");
        return;
      }

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      hasLocalOfferRef.current = true;
      sendMessage("signal", { kind: "offer", sdp: offer });

      readySentRef.current = true;
      setCanStartCall(false);
      setCanHangUp(true);
      logStatus("Calling peer...");
    } catch (error) {
      console.error("Error starting call", error);
      logStatus("Unable to start the call. Please try again.");
    } finally {
      isMakingOfferRef.current = false;
    }
  }, [addLocalTracks, createPeerConnection, ensureLocalMedia, logStatus, sendMessage]);

  const handleSignalMessage = useCallback(
    async (data) => {
      if (!data || !data.kind) return;

      try {
        switch (data.kind) {
          case "offer": {
            await ensureLocalMedia();
            const pc = createPeerConnection();
            addLocalTracks();
            await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
            await flushPendingCandidates();
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            sendMessage("signal", { kind: "answer", sdp: answer });
            setCanHangUp(true);
            logStatus("Answer sent. Connecting to peer...");
            readySentRef.current = true;
            break;
          }
          case "answer": {
            if (!pcRef.current) return;
            await pcRef.current.setRemoteDescription(new RTCSessionDescription(data.sdp));
            await flushPendingCandidates();
            logStatus("Received answer. Finalizing connection...");
            hasLocalOfferRef.current = false;
            break;
          }
          case "ice-candidate": {
            if (!data.candidate) return;
            const pc = pcRef.current;
            if (!pc || !pc.remoteDescription) {
              pendingCandidatesRef.current.push(data.candidate);
              return;
            }
            try {
              await pc.addIceCandidate(data.candidate);
            } catch (error) {
              console.warn("Error adding ICE candidate", error);
              pendingCandidatesRef.current.push(data.candidate);
            }
            break;
          }
          case "ready": {
            if (!isPrimaryRef.current) break;
            const pc = createPeerConnection();
            if (pc.signalingState !== "stable") break;
            if (hasLocalOfferRef.current) break;
            setCanStartCall(true);
            await startCall();
            break;
          }
          default:
            break;
        }
      } catch (error) {
        console.error("Error handling signaling message", data, error);
        logStatus("Error during signaling. Try rejoining the room.");
      }
    },
    [addLocalTracks, createPeerConnection, ensureLocalMedia, flushPendingCandidates, logStatus, sendMessage, startCall]
  );

  const connectToSignaling = useCallback(() => {
    if (!signalingUrl) return null;

    const existing = wsRef.current;
    if (existing && [WebSocket.OPEN, WebSocket.CONNECTING].includes(existing.readyState)) {
      return existing;
    }

    const ws = new WebSocket(signalingUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      logStatus("Connected to signaling server.");
      if (joinPendingRef.current && roomRef.current) {
        sendMessage("join");
        logStatus(`Joined room: ${roomRef.current}`);
        joinPendingRef.current = false;
      }
    };

    ws.onclose = () => {
      logStatus("Disconnected from signaling server.");
      setCanStartCall(false);
      setCanHangUp(false);
      wsRef.current = null;
      readySentRef.current = false;
      hasLocalOfferRef.current = false;
      isMakingOfferRef.current = false;
    };

    ws.onerror = () => {
      logStatus("Unable to connect to signaling server.");
      joinPendingRef.current = false;
      readySentRef.current = false;
    };

    ws.onmessage = (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch (error) {
        console.warn("Ignoring malformed signaling payload", event.data);
        return;
      }

      const { type } = message || {};
      switch (type) {
        case "peers": {
          const havePeer = (message.count || 0) > 0;
          setCanStartCall(havePeer);
          setCanHangUp(false);
          isPrimaryRef.current = (message.count || 0) === 0;
          logStatus(
            havePeer
              ? "Peer found. You can start a call."
              : "Waiting for another participant to join."
          );
          if (havePeer && !readySentRef.current) {
            sendMessage("signal", { kind: "ready" });
            readySentRef.current = true;
          }
          if (!havePeer) {
            readySentRef.current = false;
            hasLocalOfferRef.current = false;
          }
          break;
        }
        case "peer-joined": {
          setCanStartCall(true);
          logStatus("Peer joined. You can start a call.");
          if (!readySentRef.current) {
            sendMessage("signal", { kind: "ready" });
            readySentRef.current = true;
          }
          break;
        }
        case "peer-left": {
          logStatus("Peer left the room.");
          endCall();
          readySentRef.current = false;
          hasLocalOfferRef.current = false;
          isPrimaryRef.current = true;
          setCanStartCall(false);
          break;
        }
        case "signal": {
          handleSignalMessage(message.data);
          break;
        }
        default:
          break;
      }
    };

  return ws;
}, [endCall, handleSignalMessage, logStatus, sendMessage, signalingUrl]);

  const joinRoom = useCallback(
    async (roomIdValue) => {
      const trimmedRoomId = roomIdValue.trim();
      if (!trimmedRoomId) {
        logStatus("Room ID cannot be empty.");
        return false;
      }

      roomRef.current = trimmedRoomId;
      joinPendingRef.current = true;
      readySentRef.current = false;
      hasLocalOfferRef.current = false;
      isMakingOfferRef.current = false;
      pendingCandidatesRef.current = [];
      isPrimaryRef.current = false;

      try {
        await ensureLocalMedia();
      } catch {
        joinPendingRef.current = false;
        return false;
      }

      if (localVideoRef.current && localStreamRef.current) {
        localVideoRef.current.srcObject = localStreamRef.current;
      }

      const ws = connectToSignaling();
      if (ws && ws.readyState === WebSocket.OPEN) {
        sendMessage("join");
        logStatus(`Joined room: ${trimmedRoomId}`);
        joinPendingRef.current = false;
      } else {
        logStatus("Connecting to signaling server...");
      }

      return true;
    },
    [connectToSignaling, ensureLocalMedia, logStatus, sendMessage]
  );

  const handleStartCallClick = useCallback(async () => {
    if (roomsLoading) {
      logStatus("Assigned lessons are still loading. Please wait...");
      return;
    }

    const trimmedRoomId = roomIdInput.trim();
    if (!trimmedRoomId) {
      logStatus("Room ID cannot be empty.");
      return;
    }

    if (!roomRef.current || roomRef.current !== trimmedRoomId) {
      const joined = await joinRoom(trimmedRoomId);
      if (!joined) return;
    }

    let attempts = 0;
    while (wsRef.current && wsRef.current.readyState === WebSocket.CONNECTING && attempts < 20) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      attempts += 1;
    }

    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      logStatus("Connecting to signaling server. Please try again in a moment.");
      return;
    }

    await startCall();
  }, [joinRoom, logStatus, roomIdInput, roomsLoading, startCall]);

  const handleHangUp = useCallback(() => {
    endCall();
    logStatus("Call ended.");
    navigate("/");
  }, [endCall, logStatus, navigate]);

  useEffect(() => {
    return () => {
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      if (pcRef.current) {
        pcRef.current.close();
        pcRef.current = null;
      }
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((track) => track.stop());
        localStreamRef.current = null;
      }
      readySentRef.current = false;
      hasLocalOfferRef.current = false;
      isMakingOfferRef.current = false;
    };
  }, []);

  return (
    <div className="min-h-screen bg-gradient-to-b from-sky-100 via-white to-indigo-50 py-12 px-4 sm:px-6 lg:px-12">
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-12">
        <header className="text-center">
          <h1 className="text-3xl font-semibold text-slate-900 sm:text-4xl">Live Lesson Studio</h1>
          <p className="mt-3 text-sm text-slate-600 sm:text-base">
            Choose an upcoming lesson and launch a SkillGrid video call.
          </p>
        </header>

        <div className="rounded-[32px] bg-white/95 p-6 shadow-2xl shadow-slate-900/10">
          <div className="space-y-3">
            <div className="gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(220px,280px)] items-start">
            <div>
              <label className="text-xs font-semibold uppercase tracking-wide text-indigo-900">
                Assigned lesson
              </label>
              <select
                value={roomIdInput}
                onChange={(event) => setRoomIdInput(event.target.value)}
                disabled={roomsLoading || availableRooms.length === 0}
                className="mt-2 w-full rounded-2xl border border-slate-300 bg-slate-100/80 px-4 py-3 text-sm font-medium text-slate-700 transition focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-200 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <option value="">
                  {roomsLoading ? "Loading assigned lessons..." : "Select a lesson room"}
                </option>
                {availableRooms.map((room) => (
                  <option key={room.id} value={room.id}>
                    {room.label}
                  </option>
                ))}
              </select>
            </div>

            </div>
            <div className="rounded-2xl border border-slate-300 bg-slate-100/80 px-4 py-3 text-sm text-slate-700 shadow-inner shadow-slate-200/60">
              <span className="block text-xs font-semibold uppercase tracking-wide text-indigo-500">
                Status
              </span>
              <p className="mt-1 text-slate-700">{status}</p>
            </div>

            <div className="grid gap-6 lg:grid-cols-2">
              <article className="flex flex-col gap-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-900">
                    You
                  </h3>
                  <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-emerald-700">
                    Preview
                  </span>
                </div>
                <video
                  ref={localVideoRef}
                  autoPlay
                  playsInline
                  muted
                  className="w-full rounded-[26px] border border-slate-300 bg-slate-900 object-cover shadow-inner shadow-slate-900/40 md:h-[320px] lg:h-[420px]"
                />
              </article>

              <article className="flex flex-col gap-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-900">
                    Peer
                  </h3>
                  <span className="rounded-full bg-sky-100 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-sky-700">
                    Waiting
                  </span>
                </div>
                <video
                  ref={remoteVideoRef}
                  autoPlay
                  playsInline
                  className="w-full rounded-[26px] border border-slate-300 bg-slate-900 object-cover shadow-inner shadow-slate-900/40 md:h-[320px] lg:h-[420px]"
                />
              </article>
            </div>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <button
                type="button"
                onClick={handleStartCallClick}
                disabled={roomsLoading || !roomIdInput}
                className="rounded-2xl bg-indigo-500 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-indigo-500/30 transition hover:bg-indigo-400 disabled:cursor-not-allowed disabled:bg-indigo-300 disabled:shadow-none"
              >
                Start Call
              </button>
              <button
                type="button"
                onClick={handleHangUp}
                disabled={!canHangUp}
                className="rounded-2xl bg-rose-500 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-rose-500/30 transition hover:bg-rose-400 disabled:cursor-not-allowed disabled:bg-rose-200 disabled:shadow-none"
              >
                Hang Up
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default VideoWebRtc;
