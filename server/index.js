'use strict';

const path = require('path');
const os = require('os');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const { RoomManager } = require('./roomManager');
const { REACTIONS, MIN_PLAYERS } = require('./constants');
const {
  sanitizeName,
  normalizeRoomCode,
  isValidRoomCode,
} = require('./util');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const CORS_ORIGIN = (process.env.CORS_ORIGIN || '').trim();

// Comma-separated allowlist in production (e.g. https://katthe.vercel.app).
// Empty or "*" reflects any origin, which is convenient for local dev / LAN.
function socketCorsOrigin() {
  if (!CORS_ORIGIN || CORS_ORIGIN === '*') return true;
  return CORS_ORIGIN.split(',').map((item) => item.trim()).filter(Boolean);
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

app.use(
  express.static(PUBLIC_DIR, {
    extensions: ['html'],
    maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0,
    setHeaders(res, filePath) {
      // Runtime config and the app shell must never be stale after a deploy.
      if (filePath.endsWith('config.js') || filePath.endsWith('index.html')) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  }),
);

app.get('/healthz', (req, res) => {
  res.json({ ok: true, rooms: roomManager.rooms.size, uptime: process.uptime() });
});

app.get('*', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: socketCorsOrigin(), credentials: true },
  pingInterval: 10000,
  pingTimeout: 20000,
  maxHttpBufferSize: 64 * 1024,
});

const roomManager = new RoomManager(io);

// --------------------------------------------------------------- utilities

function ack(respond, data) {
  if (typeof respond === 'function') respond(data);
}

function payloadOf(raw) {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

function throttle(socket, key, ms) {
  if (!socket.data.rates) socket.data.rates = {};
  const now = Date.now();
  const last = socket.data.rates[key] || 0;
  if (now - last < ms) return false;
  socket.data.rates[key] = now;
  return true;
}

/**
 * Token bucket for moves: allows short bursts (fast consecutive tricks) while
 * capping sustained spam. Capacity = burst size, refilled over windowMs.
 */
function allowBurst(socket, key, capacity, windowMs) {
  if (!socket.data.buckets) socket.data.buckets = {};
  const now = Date.now();
  let bucket = socket.data.buckets[key];
  if (!bucket) {
    bucket = { tokens: capacity, at: now };
    socket.data.buckets[key] = bucket;
  }
  const refill = ((now - bucket.at) / windowMs) * capacity;
  bucket.tokens = Math.min(capacity, bucket.tokens + Math.max(0, refill));
  bucket.at = now;
  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1;
  return true;
}

/**
 * Resolve the authenticated seat for this socket.
 * The token + socket id must both match, so a replaced/stale socket can never
 * act for a player.
 */
function binding(socket) {
  const data = socket.data || {};
  if (!data.roomCode || !data.playerId || !data.token) return null;
  const room = roomManager.getRoom(data.roomCode);
  if (!room) return null;
  const player = room.players.find((p) => p.id === data.playerId);
  if (!player) return null;
  if (player.token !== data.token) return null;
  if (player.socketId !== socket.id) return null;
  return { room, player };
}

function bind(socket, room, player) {
  if (!socket.data.rates) socket.data.rates = {};
  socket.data.roomCode = room.code;
  socket.data.playerId = player.id;
  socket.data.token = player.token;
}

function unbind(socket) {
  const rates = (socket.data && socket.data.rates) || {};
  const buckets = (socket.data && socket.data.buckets) || {};
  socket.data = { rates, buckets };
}

function sessionResponse(room, player) {
  return {
    ok: true,
    code: room.code,
    token: player.token,
    playerId: player.id,
    name: player.name,
  };
}

// ------------------------------------------------------------------ sockets

io.on('connection', (socket) => {
  socket.data.rates = {};

  socket.on('createRoom', (raw, respond) => {
    if (binding(socket)) {
      return ack(respond, { ok: false, error: 'You are already seated in a room.' });
    }

    const payload = payloadOf(raw);
    const name = sanitizeName(payload.name);
    if (!name) {
      return ack(respond, { ok: false, error: 'Please enter a display name.' });
    }
    // Rate limit only valid attempts, so fixing a typo never feels like a penalty.
    if (!throttle(socket, 'create', 2500)) {
      return ack(respond, { ok: false, error: 'Slow down a moment, then try again.' });
    }

    const { room, player } = roomManager.createRoom(name, socket.id);
    bind(socket, room, player);
    socket.join(room.code);

    ack(respond, sessionResponse(room, player));
    roomManager.broadcast(room);
    socket.to(room.code).emit('gameEvent', {
      type: 'playerJoined',
      playerId: player.id,
      name: player.name,
      ts: Date.now(),
    });
  });

  socket.on('joinRoom', (raw, respond) => {
    if (binding(socket)) {
      return ack(respond, { ok: false, error: 'You are already seated in a room.' });
    }

    const payload = payloadOf(raw);
    const name = sanitizeName(payload.name);
    const code = normalizeRoomCode(payload.code);

    if (!name) {
      return ack(respond, { ok: false, error: 'Please enter a display name.' });
    }
    if (!isValidRoomCode(code)) {
      return ack(respond, { ok: false, error: 'Enter a valid 5-character room code.' });
    }
    if (!throttle(socket, 'join', 900)) {
      return ack(respond, { ok: false, error: 'Slow down a moment, then try again.' });
    }

    const room = roomManager.getRoom(code);
    if (!room) {
      return ack(respond, { ok: false, error: 'No room with that code. Check the code and try again.' });
    }

    const result = roomManager.joinRoom(room, name, socket.id);
    if (!result.ok) return ack(respond, { ok: false, error: result.error });

    bind(socket, room, result.player);
    socket.join(room.code);

    ack(respond, sessionResponse(room, result.player));
    roomManager.broadcast(room);
    socket.to(room.code).emit('gameEvent', {
      type: 'playerJoined',
      playerId: result.player.id,
      name: result.player.name,
      ts: Date.now(),
    });
  });

  socket.on('rejoin', (raw, respond) => {
    if (!throttle(socket, 'rejoin', 500)) {
      return ack(respond, { ok: false, error: 'Please wait a moment.' });
    }

    const payload = payloadOf(raw);
    const code = normalizeRoomCode(payload.code);
    const token = typeof payload.token === 'string' ? payload.token : '';

    if (!isValidRoomCode(code) || !token) {
      return ack(respond, { ok: false, error: 'Invalid session.' });
    }

    const room = roomManager.getRoom(code);
    const result = roomManager.rejoin(room, token, socket.id);
    if (!result.ok) return ack(respond, { ok: false, error: result.error });

    const oldCode = socket.data.roomCode;
    if (oldCode && oldCode !== room.code) socket.leave(oldCode);

    bind(socket, room, result.player);
    socket.join(room.code);

    ack(respond, sessionResponse(room, result.player));
    roomManager.broadcast(room);
    socket.to(room.code).emit('gameEvent', {
      type: 'playerReconnected',
      playerId: result.player.id,
      name: result.player.name,
      ts: Date.now(),
    });
  });

  socket.on('leaveRoom', (raw, respond) => {
    const found = binding(socket);
    if (!found) return ack(respond, { ok: false, error: 'You are not in a room.' });

    const { room, player } = found;
    unbind(socket);
    socket.leave(room.code);
    roomManager.leaveRoom(room, player);
    ack(respond, { ok: true });
  });

  socket.on('updateSettings', (raw, respond) => {
    const found = binding(socket);
    if (!found) return ack(respond, { ok: false, error: 'You are not in a room.' });

    const { room, player } = found;
    if (room.hostId !== player.id) {
      return ack(respond, { ok: false, error: 'Only the host can change settings.' });
    }
    if (room.phase !== 'lobby') {
      return ack(respond, { ok: false, error: 'Settings are locked once the game starts.' });
    }

    const payload = payloadOf(raw);
    roomManager.updateSettings(room, payloadOf(payload.settings));
    roomManager.broadcast(room);
    ack(respond, { ok: true });
  });

  socket.on('startGame', (raw, respond) => {
    const found = binding(socket);
    if (!found) return ack(respond, { ok: false, error: 'You are not in a room.' });

    const { room, player } = found;
    if (room.hostId !== player.id) {
      return ack(respond, { ok: false, error: 'Only the host can start the game.' });
    }

    const result = roomManager.startGame(room);
    ack(respond, result.ok ? { ok: true } : { ok: false, error: result.error });
  });

  socket.on('playCard', (raw, respond) => {
    // A fixed cooldown would reject a fast player who leads two tricks in quick
    // succession, so moves use a burst-friendly token bucket. Strict turn and
    // turnSeq checks remain the real gate.
    if (!allowBurst(socket, 'play', 20, 1000)) {
      return ack(respond, { ok: false, error: 'Too many moves at once.' });
    }

    const found = binding(socket);
    if (!found) return ack(respond, { ok: false, error: 'You are not in a room.' });

    const { room, player } = found;
    if (!room.game || room.game.phase !== 'playing') {
      return ack(respond, { ok: false, error: 'The game is not running.' });
    }

    const payload = payloadOf(raw);
    const result = room.game.playCard(player.id, payload.cardId, payload.turnSeq);

    if (!result.ok) {
      ack(respond, { ok: false, error: result.error, code: result.code });
      socket.emit('gameEvent', {
        type: 'moveRejected',
        reason: result.error,
        code: result.code,
        ts: Date.now(),
      });
      return;
    }

    ack(respond, { ok: true });
    roomManager.afterGameChange(room);
  });

  socket.on('reaction', (raw, respond) => {
    const found = binding(socket);
    if (!found) return ack(respond, { ok: false, error: 'You are not in a room.' });

    const { room, player } = found;
    if (room.phase !== 'playing' && room.phase !== 'ended') {
      return ack(respond, { ok: false, error: 'Reactions are available during a game.' });
    }
    if (!throttle(socket, 'reaction', 1100)) {
      return ack(respond, { ok: false, error: 'Easy there!' });
    }

    const payload = payloadOf(raw);
    if (!REACTIONS.includes(payload.emoji)) {
      return ack(respond, { ok: false, error: 'Unknown reaction.' });
    }

    io.to(room.code).emit('reaction', {
      playerId: player.id,
      name: player.name,
      emoji: payload.emoji,
      ts: Date.now(),
    });
    ack(respond, { ok: true });
  });

  socket.on('askLastCard', (raw, respond) => {
    const found = binding(socket);
    if (!found) return ack(respond, { ok: false, error: 'You are not in a room.' });

    const { room, player } = found;
    if (!room.game || room.game.phase !== 'playing') {
      return ack(respond, { ok: false, error: 'The game is not running.' });
    }

    const result = room.game.askLastCard(player.id);
    if (!result.ok) return ack(respond, { ok: false, error: result.error });
    ack(respond, { ok: true, targetId: result.targetId, deadline: result.deadline });
    roomManager.afterGameChange(room);
  });

  socket.on('respondAsk', (raw, respond) => {
    const found = binding(socket);
    if (!found) return ack(respond, { ok: false, error: 'You are not in a room.' });

    const { room, player } = found;
    if (!room.game || room.game.phase !== 'playing') {
      return ack(respond, { ok: false, error: 'The game is not running.' });
    }

    const payload = payloadOf(raw);
    const result = room.game.respondAsk(player.id, Boolean(payload.give));
    if (!result.ok) return ack(respond, { ok: false, error: result.error });
    ack(respond, { ok: true, gave: result.gave });
    roomManager.afterGameChange(room);
  });

  // ------------------------------------------------------------ voice chat
  // Voice audio itself is peer-to-peer (WebRTC); the server only tracks who
  // has voice switched on and relays small signaling messages between seats.

  socket.on('voiceJoin', (raw, respond) => {
    const found = binding(socket);
    if (!found) return ack(respond, { ok: false, error: 'You are not in a room.' });
    const { room, player } = found;
    if (!player.voice) {
      player.voice = true;
      room.lastActivity = Date.now();
      roomManager.broadcast(room);
    }
    ack(respond, { ok: true });
  });

  socket.on('voiceLeave', (raw, respond) => {
    const found = binding(socket);
    if (!found) return ack(respond, { ok: false, error: 'You are not in a room.' });
    const { room, player } = found;
    if (player.voice) {
      player.voice = false;
      room.lastActivity = Date.now();
      roomManager.broadcast(room);
    }
    ack(respond, { ok: true });
  });

  socket.on('voiceSignal', (raw) => {
    const found = binding(socket);
    if (!found) return;
    const { room, player } = found;
    const payload = payloadOf(raw);
    const to = typeof payload.to === 'string' ? payload.to : '';
    const data = payload.data;
    if (!to || to === player.id) return;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    if (data.type !== 'offer' && data.type !== 'answer' && data.type !== 'candidate') return;
    let size = 0;
    try { size = JSON.stringify(data).length; } catch { return; }
    if (size > 20000) return;
    if (!allowBurst(socket, 'voiceSignal', 160, 1000)) return;

    const target = room.players.find((p) => p.id === to && !p.left);
    if (!target || !target.connected || !target.socketId) return;
    if (!player.voice || !target.voice) return;
    io.to(target.socketId).emit('voiceSignal', { fromId: player.id, data });
  });

  socket.on('kickPlayer', (raw, respond) => {
    const found = binding(socket);
    if (!found) return ack(respond, { ok: false, error: 'You are not in a room.' });

    const { room, player } = found;
    if (room.hostId !== player.id) {
      return ack(respond, { ok: false, error: 'Only the host can remove players.' });
    }
    if (room.phase !== 'lobby') {
      return ack(respond, { ok: false, error: 'Players can only be removed in the lobby.' });
    }

    const payload = payloadOf(raw);
    const target = room.players.find((p) => p.id === payload.playerId);
    if (!target) return ack(respond, { ok: false, error: 'Player not found.' });
    if (target.id === player.id) {
      return ack(respond, { ok: false, error: 'You cannot remove yourself.' });
    }

    if (target.socketId) {
      const targetSocket = io.sockets.sockets.get(target.socketId);
      if (targetSocket) {
        targetSocket.emit('kicked', { reason: 'The host removed you from the room.' });
        unbind(targetSocket);
        targetSocket.leave(room.code);
      }
    }

    roomManager.leaveRoom(room, target, { kicked: true });
    ack(respond, { ok: true });
  });

  socket.on('skipOffline', (raw, respond) => {
    const found = binding(socket);
    if (!found) return ack(respond, { ok: false, error: 'You are not in a room.' });

    const { room, player } = found;
    if (room.hostId !== player.id) {
      return ack(respond, { ok: false, error: 'Only the host can skip a turn.' });
    }
    if (!room.game || room.game.phase !== 'playing') {
      return ack(respond, { ok: false, error: 'The game is not running.' });
    }

    const currentId = room.game.turnPlayerId;
    const current = room.players.find((p) => p.id === currentId);
    if (!current || current.connected) {
      return ack(respond, { ok: false, error: 'The current player is online.' });
    }

    const card = room.game.autoPlayCard(currentId);
    if (!card) {
      return ack(respond, { ok: false, error: 'Could not auto-play for that player.' });
    }
    room.game.noteEvent({ type: 'autoPlayed', playerId: currentId, card, byHost: true });
    ack(respond, { ok: true });
    roomManager.afterGameChange(room);
  });

  socket.on('rematch', (raw, respond) => {
    const found = binding(socket);
    if (!found) return ack(respond, { ok: false, error: 'You are not in a room.' });

    const { room, player } = found;
    if (room.hostId !== player.id) {
      return ack(respond, { ok: false, error: 'Only the host can start a rematch.' });
    }
    if (room.phase !== 'ended') {
      return ack(respond, { ok: false, error: 'The game is not over yet.' });
    }

    const result = roomManager.rematch(room);
    ack(respond, result.ok ? { ok: true } : { ok: false, error: result.error });
  });

  socket.on('toLobby', (raw, respond) => {
    const found = binding(socket);
    if (!found) return ack(respond, { ok: false, error: 'You are not in a room.' });

    const { room, player } = found;
    if (room.hostId !== player.id) {
      return ack(respond, { ok: false, error: 'Only the host can return to the lobby.' });
    }

    roomManager.toLobby(room);
    ack(respond, { ok: true });
  });

  socket.on('requestState', (raw, respond) => {
    const found = binding(socket);
    if (!found) return ack(respond, { ok: false, error: 'You are not in a room.' });
    socket.emit('state', roomManager.publicRoomState(found.room, found.player.id));
    ack(respond, { ok: true });
  });

  socket.on('disconnect', () => {
    const found = binding(socket);
    if (!found) return;
    roomManager.handleDisconnect(found.room, found.player);
  });
});

// ------------------------------------------------------------------- listen

function logUrls(port) {
  const publicUrl = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').trim();
  const lines = [
    '',
    '  \uD83E\uDECF  KATTHE server is running',
    `  Local:    http://localhost:${port}`,
  ];
  if (publicUrl) lines.push(`  Public:   ${publicUrl}`);
  for (const nets of Object.values(os.networkInterfaces())) {
    for (const net of nets || []) {
      if (net.family === 'IPv4' && !net.internal) {
        lines.push(`  Network:  http://${net.address}:${port}`);
      }
    }
  }
  lines.push('', `  ${MIN_PLAYERS}+ players. Share the link with friends anywhere.`, '');
  console.log(lines.join('\n'));
}

function start(port = PORT, { quiet = false } = {}) {
  return new Promise((resolve, reject) => {
    if (server.listening) {
      resolve(server.address().port);
      return;
    }
    server.once('error', reject);
    server.listen(port, () => {
      const actual = server.address().port;
      if (!quiet) logUrls(actual);
      resolve(actual);
    });
  });
}

function stop() {
  return new Promise((resolve) => {
    io.close(() => {
      if (!server.listening) resolve();
      else server.close(() => resolve());
    });
  });
}

function shutdown(signal) {
  console.log(`\n${signal} received, shutting down...`);
  stop().then(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}

if (require.main === module) {
  start().catch((err) => {
    console.error('Failed to start server:', err.message);
    process.exit(1);
  });
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

module.exports = { app, server, io, roomManager, start, stop };
