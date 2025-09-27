const path = require('path');
const express = require('express');
const http = require('http');
const WebSocket = require('ws');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// Serve static files from public/
app.use(express.static(path.join(__dirname, 'public')));

// In-memory room management: roomId -> Set of ws clients
const rooms = new Map();

function getOrCreateRoom(roomId) {
  if (!rooms.has(roomId)) {
    rooms.set(roomId, new Set());
  }
  return rooms.get(roomId);
}

function broadcastToRoom(roomId, sender, data) {
  const room = rooms.get(roomId);
  if (!room) return;
  for (const client of room) {
    if (client !== sender && client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify(data));
    }
  }
}

wss.on('connection', (ws) => {
  ws.roomId = null;

  ws.on('message', (message) => {
    let payload;
    try {
      payload = JSON.parse(message);
    } catch (e) {
      return;
    }

    const { type, roomId, data } = payload || {};

    switch (type) {
      case 'join': {
        const room = getOrCreateRoom(roomId);
        room.add(ws);
        ws.roomId = roomId;
        // Notify others that someone joined
        broadcastToRoom(roomId, ws, { type: 'peer-joined' });
        // Tell the new client current peer count
        ws.send(JSON.stringify({ type: 'peers', count: room.size - 1 }));
        break;
      }
      case 'signal': {
        if (!ws.roomId) return;
        broadcastToRoom(ws.roomId, ws, { type: 'signal', data });
        break;
      }
      default:
        break;
    }
  });

  ws.on('close', () => {
    const { roomId } = ws;
    if (!roomId) return;
    const room = rooms.get(roomId);
    if (!room) return;
    room.delete(ws);
    if (room.size === 0) {
      rooms.delete(roomId);
    } else {
      broadcastToRoom(roomId, ws, { type: 'peer-left' });
    }
  });
});

const PORT = process.env.PORT || 3883;
server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});


