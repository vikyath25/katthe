'use strict';

const crypto = require('crypto');
const { GameEngine } = require('./gameEngine');
const { decksForPlayerCount } = require('./deck');
const {
  DEFAULT_SETTINGS,
  ROOM_CODE_LENGTH,
  ROOM_CODE_ALPHABET,
  MIN_PLAYERS,
  MAX_DECKS,
} = require('./constants');
const { isValidTurnTimer, isValidDeckMode } = require('./util');

const EMPTY_ROOM_TTL_MS = 15 * 60 * 1000; // 15 minutes after everyone disconnects
const IDLE_ROOM_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const HOST_TRANSFER_DELAY_MS = 15 * 1000;

class RoomManager {
  constructor(io, { voicePackStore = null } = {}) {
    this.io = io;
    this.rooms = new Map();
    this.voicePackStore = voicePackStore;

    const sweeper = setInterval(() => this.sweepIdleRooms(), 10 * 60 * 1000);
    if (sweeper.unref) sweeper.unref();
  }

  // ---------------------------------------------------------------- creation

  _makeCode() {
    let code;
    do {
      code = '';
      for (let i = 0; i < ROOM_CODE_LENGTH; i += 1) {
        code += ROOM_CODE_ALPHABET[crypto.randomInt(ROOM_CODE_ALPHABET.length)];
      }
    } while (this.rooms.has(code));
    return code;
  }

  _makeId() {
    return `p_${crypto.randomBytes(9).toString('base64url')}`;
  }

  _makeToken() {
    return crypto.randomBytes(24).toString('base64url');
  }

  _newPlayer(name, socketId) {
    return {
      id: this._makeId(),
      token: this._makeToken(),
      name,
      seat: -1,
      socketId,
      connected: true,
      safe: false,
      left: false,
      place: null,
      voice: false,
      hand: [],
      joinedAt: Date.now(),
    };
  }

  _assignSeat(room, player) {
    const used = new Set(room.players.map((p) => p.seat));
    let seat = 0;
    while (used.has(seat)) seat += 1;
    player.seat = seat;
  }

  createRoom(name, socketId) {
    const room = {
      code: this._makeCode(),
      createdAt: Date.now(),
      lastActivity: Date.now(),
      hostId: null,
      phase: 'lobby',
      settings: { ...DEFAULT_SETTINGS },
      players: [],
      game: null,
      turnTimer: null,
      timerKey: null,
      hostTransferTimer: null,
      emptyTimer: null,
    };

    const player = this._newPlayer(name, socketId);
    this._assignSeat(room, player);
    room.players.push(player);
    room.hostId = player.id;

    this.rooms.set(room.code, room);
    return { room, player };
  }

  getRoom(code) {
    return this.rooms.get(code) || null;
  }

  getPlayerByToken(room, token) {
    if (!room || typeof token !== 'string') return null;
    return room.players.find((p) => p.token === token) || null;
  }

  joinRoom(room, name, socketId) {
    if (!room) return { ok: false, error: 'That room code does not exist.' };
    if (room.phase !== 'lobby') {
      return {
        ok: false,
        error: 'That game has already started. Rejoin with your saved session instead.',
      };
    }

    const player = this._newPlayer(name, socketId);
    this._assignSeat(room, player);
    room.players.push(player);
    room.players.sort((a, b) => a.seat - b.seat);
    room.lastActivity = Date.now();

    this._cancelEmptyCleanup(room);
    return { ok: true, player };
  }

  rejoin(room, token, socketId) {
    if (!room) return { ok: false, error: 'That room no longer exists.' };
    const player = this.getPlayerByToken(room, token);
    if (!player || player.left) {
      return { ok: false, error: 'Your seat is no longer available.' };
    }

    if (player.socketId && player.socketId !== socketId) {
      const oldSocket = this.io.sockets.sockets.get(player.socketId);
      if (oldSocket) {
        oldSocket.emit('sessionReplaced');
        oldSocket.data = {};
        oldSocket.leave(room.code);
      }
    }

    player.socketId = socketId;
    player.connected = true;
    player.voice = false; // the new tab must re-join voice chat explicitly
    room.lastActivity = Date.now();
    this._cancelEmptyCleanup(room);
    this._cancelHostTransfer(room);

    // If the old host left for good and nobody could take over at the time
    // (everyone else was offline), the first player back claims the empty throne.
    const hostPlayer = room.players.find((p) => p.id === room.hostId);
    if (!hostPlayer || hostPlayer.left) this.transferHost(room);

    return { ok: true, player };
  }

  // ------------------------------------------------------------------ leave

  leaveRoom(room, player, { kicked = false } = {}) {
    if (!room || !player) return;

    if (room.game && room.game.phase === 'playing') {
      room.game.removePlayer(player.id);
    }

    room.players = room.players.filter((p) => p.id !== player.id);
    room.lastActivity = Date.now();

    if (room.hostId === player.id) {
      room.hostId = null;
      this.transferHost(room);
    }

    if (!room.players.length) {
      this.deleteRoom(room);
      return;
    }

    if (room.game) {
      this.afterGameChange(room);
    } else {
      this.broadcast(room);
    }

    if (kicked) {
      this.io.to(room.code).emit('gameEvent', {
        type: 'playerLeft',
        playerId: player.id,
        name: player.name,
        kicked: true,
        ts: Date.now(),
      });
    }
  }

  transferHost(room) {
    if (!room || !room.players.length) return;
    const current = room.players.find((p) => p.id === room.hostId);
    if (current && current.connected) return;
    const candidates = room.players
      .filter((p) => p.connected && !p.left)
      .sort((a, b) => a.seat - b.seat);
    if (candidates.length) {
      room.hostId = candidates[0].id;
      room.lastActivity = Date.now();
    }
  }

  // ---------------------------------------------------------------- settings

  updateSettings(room, patch) {
    if (!patch || typeof patch !== 'object') return;
    if (patch.firstRoundSafe !== undefined) {
      room.settings.firstRoundSafe = Boolean(patch.firstRoundSafe);
    }
    if (patch.turnTimer !== undefined) {
      const timer = isValidTurnTimer(patch.turnTimer);
      if (timer !== null) room.settings.turnTimer = timer;
    }
    if (patch.deckMode !== undefined) {
      const mode = isValidDeckMode(patch.deckMode);
      if (mode !== null) room.settings.deckMode = mode;
    }
    if (patch.tochooLead !== undefined && ['picker', 'thrower'].includes(patch.tochooLead)) {
      room.settings.tochooLead = patch.tochooLead;
    }
    room.lastActivity = Date.now();
  }

  // ------------------------------------------------------------------- game

  startGame(room) {
    if (room.phase !== 'lobby') {
      return { ok: false, error: 'The game is already running.' };
    }
    const active = room.players.filter((p) => !p.left);
    if (active.length < MIN_PLAYERS) {
      return { ok: false, error: 'You need at least 2 players to start.' };
    }

    const game = new GameEngine(room);
    const result = game.start();
    if (!result.ok) return result;

    room.game = game;
    room.phase = 'playing';
    this.afterGameChange(room);
    return { ok: true };
  }

  resetToLobby(room) {
    room.game = null;
    room.phase = 'lobby';
    room.timerKey = null;
    if (room.turnTimer) {
      clearTimeout(room.turnTimer);
      room.turnTimer = null;
    }
    for (const p of room.players) {
      p.hand = [];
      p.safe = false;
      p.place = null;
    }
    room.lastActivity = Date.now();
  }

  toLobby(room) {
    this.resetToLobby(room);
    this.broadcast(room);
  }

  rematch(room) {
    this.resetToLobby(room);
    const active = room.players.filter((p) => !p.left);
    if (active.length < MIN_PLAYERS) {
      this.broadcast(room);
      return { ok: false, error: 'You need at least 2 players to play again.' };
    }
    return this.startGame(room);
  }

  // --------------------------------------------------------------- presence

  handleDisconnect(room, player) {
    if (!room || !player) return;
    player.connected = false;
    player.voice = false;
    player.socketId = null;
    room.lastActivity = Date.now();

    this.broadcast(room);

    if (room.hostId === player.id && room.phase !== 'playing') {
      this._cancelHostTransfer(room);
      room.hostTransferTimer = setTimeout(() => {
        room.hostTransferTimer = null;
        if (room.phase === 'lobby' || room.phase === 'ended') {
          this.transferHost(room);
          this.broadcast(room);
        }
      }, HOST_TRANSFER_DELAY_MS);
      if (room.hostTransferTimer.unref) room.hostTransferTimer.unref();
    }

    const anyConnected = room.players.some((p) => p.connected);
    if (!anyConnected) this._scheduleEmptyCleanup(room);
  }

  _cancelEmptyCleanup(room) {
    if (room.emptyTimer) {
      clearTimeout(room.emptyTimer);
      room.emptyTimer = null;
    }
  }

  _cancelHostTransfer(room) {
    if (room.hostTransferTimer) {
      clearTimeout(room.hostTransferTimer);
      room.hostTransferTimer = null;
    }
  }

  _scheduleEmptyCleanup(room) {
    if (!room.players.length) {
      this.deleteRoom(room);
      return;
    }
    this._cancelEmptyCleanup(room);
    room.emptyTimer = setTimeout(() => {
      room.emptyTimer = null;
      const stillEmpty = !room.players.some((p) => p.connected);
      if (stillEmpty) this.deleteRoom(room);
    }, EMPTY_ROOM_TTL_MS);
    if (room.emptyTimer.unref) room.emptyTimer.unref();
  }

  deleteRoom(room) {
    if (!room) return;
    this._cancelEmptyCleanup(room);
    this._cancelHostTransfer(room);
    if (room.turnTimer) {
      clearTimeout(room.turnTimer);
      room.turnTimer = null;
    }
    this.io.to(room.code).emit('roomClosed');
    this.rooms.delete(room.code);
  }

  sweepIdleRooms() {
    const now = Date.now();
    for (const room of this.rooms.values()) {
      const anyConnected = room.players.some((p) => p.connected);
      if (!anyConnected && now - room.lastActivity > IDLE_ROOM_TTL_MS) {
        this.deleteRoom(room);
      }
    }
  }

  // ----------------------------------------------------------------- timers

  syncTurnTimer(room) {
    const game = room.game;
    const clear = () => {
      if (room.turnTimer) {
        clearTimeout(room.turnTimer);
        room.turnTimer = null;
      }
    };
    if (!game || game.phase !== 'playing') {
      clear();
      room.timerKey = null;
      return;
    }

    // A completed trick first sits on the table for a beat so everyone sees
    // the final card before it is discarded or picked up. That settle window
    // runs its own timer and pauses both the turn clock and asks.
    let key = null;
    let kind = null;
    let deadline = null;
    let targetId = null;
    let resolveAt = null;
    if (game.resolving) {
      kind = 'resolve';
      deadline = game.resolving.resolveAt;
      resolveAt = game.resolving.resolveAt;
      key = `resolve:${game.turnSeq}:${resolveAt}`;
    } else if (game.pendingAsk) {
      kind = 'ask';
      targetId = game.pendingAsk.targetId;
      deadline = game.pendingAsk.deadline;
      key = `ask:${game.turnSeq}:${targetId}:${deadline}`;
    } else if (game.settings.turnTimer > 0 && game.turnDeadline) {
      kind = 'turn';
      deadline = game.turnDeadline;
      key = `turn:${game.turnSeq}:${deadline}`;
    }

    if (key && room.timerKey === key && room.turnTimer) return;
    clear();
    room.timerKey = key;
    if (!key) return;

    const delay = Math.max(0, deadline - Date.now());
    room.turnTimer = setTimeout(() => {
      room.turnTimer = null;
      room.timerKey = null;
      if (kind === 'resolve') this.handleResolveTimeout(room, game.turnSeq, resolveAt);
      else if (kind === 'ask') this.handleAskTimeout(room, game.turnSeq, targetId);
      else this.handleTurnTimeout(room, game.turnSeq);
    }, delay + (kind === 'resolve' ? 15 : 40));
    if (room.turnTimer.unref) room.turnTimer.unref();
  }

  handleResolveTimeout(room, seq, resolveAt) {
    const game = room.game;
    if (!game || game.phase !== 'playing' || game.turnSeq !== seq) return;
    if (!game.resolving || game.resolving.resolveAt !== resolveAt) return;
    const result = game.finishResolve();
    if (!result.ok) return;
    this.afterGameChange(room);
  }

  handleAskTimeout(room, seq, targetId) {
    const game = room.game;
    if (!game || game.phase !== 'playing' || game.turnSeq !== seq) return;
    if (!game.pendingAsk || game.pendingAsk.targetId !== targetId) return;
    const result = game.respondAsk(targetId, false, { timedOut: true });
    if (!result.ok) return;
    this.afterGameChange(room);
  }

  handleTurnTimeout(room, seq) {
    const game = room.game;
    if (!game || game.phase !== 'playing' || game.turnSeq !== seq) return;
    if (game.resolving || game.pendingAsk) return;

    const playerId = game.turnPlayerId;
    const card = game.autoPlayCard(playerId);

    if (!card) {
      // Invariant fallback: drop a seat that cannot produce a legal card.
      if (game.turnPlayerId === playerId) game.removePlayer(playerId);
      this.afterGameChange(room);
      return;
    }

    game.noteEvent({ type: 'autoPlayed', playerId, card });
    this.afterGameChange(room);
  }

  // -------------------------------------------------------------- broadcast

  afterGameChange(room) {
    if (!room.game) {
      this.broadcast(room);
      return;
    }
    room.phase = room.game.phase;
    room.lastActivity = Date.now();
    this.syncTurnTimer(room);
    this.broadcast(room);

    const events = room.game.drainEvents();
    for (const event of events) {
      this.io.to(room.code).emit('gameEvent', event);
    }

    if (room.game.phase === 'ended') {
      if (room.turnTimer) {
        clearTimeout(room.turnTimer);
        room.turnTimer = null;
      }
      room.timerKey = null;
    }
  }

  publicRoomState(room, playerId) {
    const player = room.players.find((p) => p.id === playerId) || null;
    const seated = room.players
      .filter((p) => !p.left)
      .sort((a, b) => a.seat - b.seat);
    const activeCount = seated.length;
    const deckPreview =
      room.settings.deckMode === 'auto'
        ? decksForPlayerCount(Math.max(1, activeCount))
        : Math.max(1, Math.min(MAX_DECKS, parseInt(room.settings.deckMode, 10) || 1));

    return {
      code: room.code,
      phase: room.phase,
      hostId: room.hostId,
      settings: { ...room.settings },
      minPlayers: MIN_PLAYERS,
      deckPreview,
      voicePacks: this.voicePackStore ? this.voicePackStore.list() : [],
      canStart: room.phase === 'lobby' && activeCount >= MIN_PLAYERS,
      players: seated.map((p) => ({
        id: p.id,
        name: p.name,
        seat: p.seat,
        isHost: p.id === room.hostId,
        isYou: p.id === playerId,
        connected: Boolean(p.connected),
        safe: Boolean(p.safe),
        place: Number.isInteger(p.place) ? p.place : null,
        voice: Boolean(p.voice),
        cardCount: p.hand.length,
      })),
      you: player
        ? {
            id: player.id,
            name: player.name,
            isHost: player.id === room.hostId,
            connected: Boolean(player.connected),
            safe: Boolean(player.safe),
            place: Number.isInteger(player.place) ? player.place : null,
            voice: Boolean(player.voice),
          }
        : null,
      game: room.game ? room.game.getStateFor(playerId) : null,
    };
  }

  broadcast(room) {
    if (!room) return;
    for (const player of room.players) {
      if (!player.connected || !player.socketId) continue;
      this.io.to(player.socketId).emit('state', this.publicRoomState(room, player.id));
    }
  }

  /** Re-send state to every room (used when the voice-pack catalog changes). */
  broadcastAll() {
    for (const room of this.rooms.values()) this.broadcast(room);
  }
}

module.exports = { RoomManager };
