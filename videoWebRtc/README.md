# WebRTC Video Chat (Minimal)

A minimal 1:1 video chat app built from scratch using WebRTC, a Node.js WebSocket signaling server, and a static frontend.

## How it works (high level)
- WebRTC establishes a direct peer-to-peer connection between browsers for audio/video. It needs a brief signaling phase to exchange connection metadata.
- The signaling server (here using `ws`) relays JSON messages: `offer`, `answer`, and `ice-candidate` between peers in the same room.
- A STUN server (Google public STUN) helps peers discover their public-facing network addresses for NAT traversal.

## Project structure
```
/ (project root)
├─ server.js          # Express + WebSocket signaling server, serves static files
├─ public/
│  ├─ index.html      # UI: room join form, local/remote videos, buttons
│  ├─ style.css       # Basic styling
│  └─ script.js       # WebRTC + signaling client logic
└─ package.json       # Scripts and deps
```

## Run locally
1. Install dependencies
```bash
npm install
```
2. Start the dev server (auto-restart)
```bash
npm run dev
```
   Or run once:
```bash
npm start
```
3. Open `http://localhost:3000` in two different tabs or two different devices/browsers.
4. Enter the same Room ID in both, then:
   - First tab joins and waits (shows "Waiting for a peer").
   - Second tab joins; the first tab now sees a peer.
   - Click "Start Call" on either side to initiate. The other side auto-answers.

Notes:
- Allow camera/microphone permissions when prompted.
- For cross-device tests on the same network, use the machine's LAN IP instead of `localhost`.

## Detailed walkthrough
### 1) Signaling server (`server.js`)
- Serves `public/` over HTTP.
- Manages in-memory `rooms: Map<roomId, Set<WebSocket>>`.
- Messages:
  - `join`: add client to room; notify others with `peer-joined`; tell newcomer peer count via `peers`.
  - `signal`: relay payload (`offer`, `answer`, `ice-candidate`) to other peers in room.
- On `close`: remove from room, notify remaining peers `peer-left`, delete empty rooms.

### 2) Client logic (`public/script.js`)
- Connects to signaling via `ws://` or `wss://` based on page protocol.
- On join: sends `join`, fetches camera/mic with `getUserMedia`, attaches to `#localVideo`.
- Creates `RTCPeerConnection` with public STUN server.
- Adds local tracks, handles ICE candidates and remote tracks.
- Offer/answer flow:
  - Caller creates offer → sets local description → sends `signal: { kind: 'offer' }`.
  - Callee receives offer → sets remote → creates answer → sets local → sends `signal: { kind: 'answer' }`.
  - Both sides exchange `ice-candidate` until `connectionState: 'connected'`.

### 3) Rooms
- Rooms are identified by any string. Anyone with the same Room ID joins the same room.
- This example is optimized for 1:1. For more than 2 peers, you need mesh/SFU logic.

## Common troubleshooting
- If video doesn’t appear:
  - Ensure both tabs granted camera/mic.
  - Check console for ICE or permission errors.
  - Verify both tabs are in the same Room ID.
- Corporate/strict NATs may block P2P; add TURN for reliability.

## Next steps / extensions
- Add a TURN server (e.g. `coturn`) for restrictive networks.
- Mute/unmute, video toggle, device selection.
- Multiple peers per room (mesh) or use an SFU like `mediasoup`/`Janus`.
- Screen sharing via `getDisplayMedia`.
- Persist rooms and auth.

## Security notes
- This demo uses in-memory rooms and no authentication.
- Use HTTPS/WSS and a secure TURN server in production.
