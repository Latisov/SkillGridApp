const joinForm = document.getElementById('joinForm');
const roomInput = document.getElementById('roomInput');
const statusEl = document.getElementById('status');
const localVideo = document.getElementById('localVideo');
const remoteVideo = document.getElementById('remoteVideo');
const startCallBtn = document.getElementById('startCallBtn');
const hangupBtn = document.getElementById('hangupBtn');

let ws;
let roomId = null;
let pc;
let localStream;

function logStatus(msg) {
  console.log(msg);
  statusEl.textContent = msg;
}

function connectSignaling() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}`);

  ws.onopen = () => logStatus('Connected to signaling server.');
  ws.onclose = () => logStatus('Disconnected from signaling server.');

  ws.onmessage = async (event) => {
    const message = JSON.parse(event.data);
    switch (message.type) {
      case 'peers': {
        const hasPeer = message.count > 0;
        logStatus(hasPeer ? 'Peer found. You can start a call.' : 'Waiting for a peer to join.');
        startCallBtn.disabled = !hasPeer;
        break;
      }
      case 'peer-joined': {
        logStatus('Peer joined. You can start a call.');
        startCallBtn.disabled = false;
        break;
      }
      case 'peer-left': {
        logStatus('Peer left.');
        endCall();
        startCallBtn.disabled = true;
        break;
      }
      case 'signal': {
        await handleSignal(message.data);
        break;
      }
      default:
        break;
    }
  };
}

function send(type, extra = {}) {
  const base = { type, roomId };
  if (type === 'signal') {
    ws.send(JSON.stringify({ ...base, data: extra }));
  } else {
    ws.send(JSON.stringify({ ...base, ...extra }));
  }
}

async function ensureLocalMedia() {
  if (localStream) return localStream;
  localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
  localVideo.srcObject = localStream;
  return localStream;
}

function addLocalTracksIfNeeded() {
  if (!pc || !localStream) return;
  const existingSenders = pc.getSenders();
  for (const track of localStream.getTracks()) {
    const alreadyAdded = existingSenders.some((sender) => sender.track && sender.track.id === track.id);
    if (!alreadyAdded) {
      pc.addTrack(track, localStream);
    }
  }
}

function createPeerConnection() {
  const config = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
  pc = new RTCPeerConnection(config);

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      send('signal', { kind: 'ice-candidate', candidate: event.candidate });
    }
  };

  pc.ontrack = (event) => {
    remoteVideo.srcObject = event.streams[0];
  };

  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected') logStatus('Peers connected.');
    if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
      logStatus('Peer connection closed.');
      endCall();
    }
  };

  return pc;
}

async function startCall() {
  await ensureLocalMedia();
  if (!pc) createPeerConnection();

  addLocalTracksIfNeeded();

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  send('signal', { kind: 'offer', sdp: offer });

  startCallBtn.disabled = true;
  hangupBtn.disabled = false;
}

function endCall() {
  if (pc) {
    pc.getSenders().forEach((sender) => sender.track && sender.track.stop());
    pc.close();
  }
  pc = null;
  hangupBtn.disabled = true;
}

async function handleSignal(data) {
  if (!data || !data.kind) {
    console.warn('Ignoring malformed signaling message', data);
    return;
  }
  switch (data.kind) {
    case 'offer': {
      await ensureLocalMedia();
      if (!pc) createPeerConnection();
      addLocalTracksIfNeeded();
      await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      send('signal', { kind: 'answer', sdp: answer });
      hangupBtn.disabled = false;
      break;
    }
    case 'answer': {
      await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
      break;
    }
    case 'ice-candidate': {
      try {
        await pc.addIceCandidate(data.candidate);
      } catch (e) {
        console.warn('Error adding ICE candidate', e);
      }
      break;
    }
    default:
      break;
  }
}

joinForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  roomId = roomInput.value.trim();
  if (!roomId) return;
  if (!ws || ws.readyState !== WebSocket.OPEN) connectSignaling();
  // Wait briefly for ws open
  await new Promise((r) => setTimeout(r, 100));
  send('join', {});
  logStatus(`Joined room: ${roomId}`);
  await ensureLocalMedia();
});

startCallBtn.addEventListener('click', startCall);
hangupBtn.addEventListener('click', endCall);


