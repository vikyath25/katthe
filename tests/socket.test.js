'use strict';

// End-to-end socket tests: real Socket.io clients against the real server.
// Covers room lifecycle, host-only controls, hidden information, move validation,
// reconnection/session takeover, and a full auto-played game to the donkey.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { io: ioClient } = require('socket.io-client');

// Uploaded voice packs in this test run go to a scratch directory, never the repo.
const TMP_PACK_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'katthe-packs-'));
process.env.VOICE_PACKS_DIR = TMP_PACK_DIR;
process.env.DEV_TOKEN = 'test-dev-secret';
// The full auto-played game exercises dozens of tricks; keep the reveal beat
// tiny by default so the suite stays fast. The dedicated reveal test raises it.
process.env.KATTHE_TRICK_REVEAL_MS = '0';
process.env.KATTHE_TOCHOO_REVEAL_MS = '0';

const { roomManager, start, stop } = require('../server/index.js');

let baseUrl = '';
const clients = new Set();

test.before(async () => {
  const port = await start(0, { quiet: true });
  baseUrl = `http://localhost:${port}`;
});

test.after(async () => {
  for (const socket of clients) socket.close();
  await stop();
  try { fs.rmSync(TMP_PACK_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ------------------------------------------------------------------ helpers

function connect() {
  const socket = ioClient(baseUrl, {
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
    timeout: 4000,
  });
  socket._lastState = null;
  socket._events = [];
  socket.on('state', (s) => { socket._lastState = s; });
  socket.on('gameEvent', (e) => { socket._events.push(e); });
  clients.add(socket);
  return socket;
}

function emitAck(socket, event, payload = {}) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, error: `ack timeout: ${event}` }), 3000);
    socket.emit(event, payload, (res) => {
      clearTimeout(timer);
      resolve(res || { ok: false, error: 'no response' });
    });
  });
}

function nextEvent(socket, event, predicate = () => true, ms = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, on);
      reject(new Error(`timeout waiting for ${event}`));
    }, ms);
    function on(data) {
      if (!predicate(data)) return;
      clearTimeout(timer);
      socket.off(event, on);
      resolve(data);
    }
    socket.on(event, on);
  });
}

function nextState(socket, predicate = () => true, ms = 3000) {
  return nextEvent(socket, 'state', predicate, ms);
}

function refreshState(socket, predicate = () => true, ms = 3000) {
  const p = nextState(socket, predicate, ms);
  return emitAck(socket, 'requestState', {}).then((res) => {
    assert.equal(res.ok, true, res.error);
    return p;
  });
}

/** Run an action and wait for the state broadcast it triggers. */
async function act(socket, event, payload, waiter, waitPredicate = () => true) {
  const statePromise = nextState(waiter, waitPredicate);
  const res = await emitAck(socket, event, payload);
  const state = await statePromise;
  return { res, state };
}

async function makeRoom(hostName, guestNames) {
  const host = connect();
  const created = await emitAck(host, 'createRoom', { name: hostName });
  assert.equal(created.ok, true, created.error);
  const guests = [];
  for (const name of guestNames) {
    const guest = connect();
    const joined = await emitAck(guest, 'joinRoom', { code: created.code, name });
    assert.equal(joined.ok, true, joined.error);
    guests.push({ socket: guest, ...joined });
  }
  return { host, ...created, guests };
}

function legalCardIds(state) {
  const g = state.game;
  const hand = g.you.hand;
  const lead = g.trick ? g.trick.leadSuit : null;
  const hasLead = lead && hand.some((c) => c.suit === lead);
  return hand.filter((c) => !hasLead || c.suit === lead).map((c) => c.id);
}

function assertNoLeak(state, foreignHandIds, secrets = []) {
  const json = JSON.stringify(state);
  for (const id of foreignHandIds) {
    // Card ids are unique per deck; at a fresh game none may appear in another seat's state.
    assert.ok(!json.includes(`"${id}"`), `foreign card ${id} leaked`);
  }
  for (const secret of secrets) {
    assert.ok(!json.includes(secret), 'secret token leaked in state');
  }
  if (!state.game) return;
  for (const p of state.game.players) {
    assert.ok(!('hand' in p), 'opponent hand leaked in game.players');
  }
  for (const p of state.players) {
    assert.ok(!('hand' in p), 'hand leaked in top-level players');
    assert.ok(!('token' in p), 'token leaked in top-level players');
  }
}

// -------------------------------------------------------------------- tests

test('room lifecycle: validation, host-only controls, hidden info, move validation', async () => {
  const host = connect();
  const guest = connect();
  const third = connect();

  // --- input validation
  assert.match((await emitAck(host, 'createRoom', { name: '   ' })).error, /name/i);
  const lobbyHost1Promise = nextState(host, (s) => s.phase === 'lobby' && s.players.length === 1);
  const created = await emitAck(host, 'createRoom', { name: '  Host  ' });
  assert.equal(created.ok, true);
  assert.match(created.code, /^[A-Z0-9]{5}$/);
  assert.equal(created.name, 'Host');
  assert.ok(created.token.length >= 16);
  assert.equal(typeof created.playerId, 'string');

  // each invalid attempt uses its own socket so the per-socket retry throttle never interferes
  const bad1 = connect();
  const bad2 = connect();
  const bad3 = connect();
  assert.match((await emitAck(bad1, 'joinRoom', { code: 'ZZZZZ', name: 'Guest' })).error, /No room/i);
  assert.match((await emitAck(bad2, 'joinRoom', { code: 'AB', name: 'Guest' })).error, /5-character/i);
  assert.match((await emitAck(bad3, 'joinRoom', { code: created.code, name: '' })).error, /name/i);
  bad1.close();
  bad2.close();
  bad3.close();

  const lobbyHost1 = await lobbyHost1Promise;
  assert.equal(lobbyHost1.you.isHost, true);
  assert.equal(lobbyHost1.canStart, false);
  assert.equal(lobbyHost1.game, null);
  assert.match((await emitAck(host, 'startGame', {})).error, /at least 2/i);

  // --- guest joins (listener armed before the join so the lobby broadcast is never missed)
  const joinedStatePromise = nextState(guest, (s) => s.phase === 'lobby' && s.players.length === 2);
  const joined = await emitAck(guest, 'joinRoom', { code: created.code, name: 'Guest' });
  assert.equal(joined.ok, true);
  const joinedState = await joinedStatePromise;
  assert.equal(joinedState.you.isHost, false);
  assert.equal(joinedState.canStart, true);
  assert.equal(joinedState.deckPreview, 1);

  // --- non-host cannot control the room
  assert.match((await emitAck(guest, 'startGame', {})).error, /host/i);
  assert.match((await emitAck(guest, 'updateSettings', { settings: { turnTimer: 30 } })).error, /host/i);
  assert.match((await emitAck(guest, 'kickPlayer', { playerId: created.playerId })).error, /host/i);
  // the rejected attempts changed nothing
  assert.equal(host._lastState.settings.turnTimer, 0);
  assert.equal(host._lastState.players.length, 2);

  // --- host updates settings; everyone sees them
  const settings = { turnTimer: 15, firstRoundSafe: false, deckMode: 2, tochooLead: 'thrower' };
  const { res: settingsRes, state: guestSettings } = await act(
    host,
    'updateSettings',
    { settings },
    guest,
    (s) => String(s.settings.deckMode) === '2',
  );
  assert.equal(settingsRes.ok, true);
  assert.equal(guestSettings.settings.turnTimer, 15);
  assert.equal(guestSettings.settings.firstRoundSafe, false);
  assert.equal(guestSettings.settings.deckMode, '2');
  assert.equal(guestSettings.settings.tochooLead, 'thrower');
  assert.equal(guestSettings.deckPreview, 2);
  // invalid settings are ignored rather than trusted
  const badSettings = await act(host, 'updateSettings', { settings: { turnTimer: 999, deckMode: 'lots' } }, guest, () => true);
  assert.equal(badSettings.res.ok, true);
  assert.equal(badSettings.state.settings.turnTimer, 15);
  assert.equal(badSettings.state.settings.deckMode, '2');

  // --- third player joins: unlimited seats
  const thirdAck = await emitAck(third, 'joinRoom', { code: created.code, name: 'Third' });
  assert.equal(thirdAck.ok, true);

  // --- host starts the game; all three receive personalized states
  const guestStartState = nextState(guest, (s) => s.phase === 'playing');
  const hostStartState = nextState(host, (s) => s.phase === 'playing');
  const thirdStartState = nextState(third, (s) => s.phase === 'playing');
  const startRes = await emitAck(host, 'startGame', {});
  assert.equal(startRes.ok, true);
  const [hState, gState, tState] = await Promise.all([hostStartState, guestStartState, thirdStartState]);

  for (const st of [hState, gState, tState]) {
    assert.equal(st.game.phase, 'playing');
    assert.equal(st.game.deckCount, 2);
    assert.equal(st.game.players.length, 3);
    assert.equal(st.game.trickNumber, 1);
    assert.equal(st.game.trick.isFirstTrick, true);
    // 104 cards / 3 players = 34, 35, 35 (one A♠ is already on the table)
    const total = st.game.players.reduce((sum, p) => sum + p.cardCount, 0);
    assert.equal(total + st.game.trick.cards.length, 104);
    // every player knows only their own hand
    assert.ok(Array.isArray(st.game.you.hand));
    assert.equal(st.game.you.id, st.you.id);
    const youEntry = st.game.players.find((p) => p.id === st.you.id);
    assert.equal(youEntry.cardCount, st.game.you.hand.length);
    assert.equal(youEntry.isYou, true);
  }

  // hidden information: no foreign card ever appears in another player's state
  assertNoLeak(gState, hState.game.you.hand.map((c) => c.id), [created.token, joined.token, thirdAck.token]);
  assertNoLeak(hState, gState.game.you.hand.map((c) => c.id), [joined.token, thirdAck.token]);
  assertNoLeak(tState, gState.game.you.hand.map((c) => c.id), [joined.token]);

  // host hand does not overlap guest hand
  const hostIds = new Set(hState.game.you.hand.map((c) => c.id));
  assert.ok(gState.game.you.hand.every((c) => !hostIds.has(c.id)));

  // --- the canonical Ace of Spades opens the game automatically
  for (const st of [hState, gState, tState]) {
    assert.equal(st.game.trick.cards.length, 1);
    assert.equal(st.game.trick.cards[0].card.id, 'S-A-0');
    assert.equal(st.game.trick.cards[0].card.suit, 'S');
    assert.equal(st.game.trick.cards[0].card.rank, 'A');
    assert.equal(st.game.trick.leadSuit, 'S');
  }
  const starterId = hState.game.trick.cards[0].playerId;
  assert.ok([hState, gState, tState].every((st) => st.game.trick.cards[0].playerId === starterId));
  const byId = new Map([
    [hState.you.id, { socket: host, state: hState }],
    [gState.you.id, { socket: guest, state: gState }],
    [tState.you.id, { socket: third, state: tState }],
  ]);
  const starter = byId.get(starterId);
  assert.ok(starter, 'opening card must belong to a seated player');
  assert.ok(
    !starter.state.game.you.hand.some((c) => c.id === 'S-A-0'),
    'the opening Ace of Spades has already left the starter hand',
  );

  // The next seat is up, not the player who just played the Ace.
  const turnId = hState.game.turnPlayerId;
  assert.ok(turnId && turnId !== starterId);
  assert.ok([hState, gState, tState].every((st) => st.game.turnPlayerId === turnId));
  const turnPlayer = byId.get(turnId);
  assert.ok(turnPlayer, 'turn player must be a seated player');
  if (hState.settings.turnTimer !== 0) {
    const remaining = turnPlayer.state.game.turnDeadline - turnPlayer.state.game.serverTime;
    assert.ok(remaining > 13000 && remaining <= 15000, `turn deadline should be about 15s, got ${remaining}`);
  }

  // --- out-of-turn play is rejected (and does not advance the game)
  const turnSeq = turnPlayer.state.game.turnSeq;
  const outOfTurn = await emitAck(starter.socket, 'playCard', {
    cardId: starter.state.game.you.hand[0].id,
    turnSeq,
  });
  assert.equal(outOfTurn.ok, false);
  assert.match(outOfTurn.error, /turn/i);

  // --- playing a card not in hand is rejected
  const notInHand = await emitAck(turnPlayer.socket, 'playCard', { cardId: 'NOT-A-CARD', turnSeq });
  assert.equal(notInHand.ok, false);
  assert.match(notInHand.error, /hand/i);

  // --- nobody can walk into a room that is already playing
  const late = connect();
  const lateJoin = await emitAck(late, 'joinRoom', { code: created.code, name: 'Late' });
  assert.equal(lateJoin.ok, false);
  assert.match(lateJoin.error, /started|session/i);
  late.close();

  // --- stale / tampered turnSeq is rejected
  const stale = await emitAck(turnPlayer.socket, 'playCard', {
    cardId: legalCardIds(turnPlayer.state)[0],
    turnSeq: turnSeq - 1,
  });
  assert.equal(stale.ok, false);
  assert.match(stale.error, /stale/i);

  const missingSeq = await emitAck(turnPlayer.socket, 'playCard', { cardId: legalCardIds(turnPlayer.state)[0] });
  assert.equal(missingSeq.ok, false);

  // --- a legal move is accepted and the turn advances
  const chosen = legalCardIds(turnPlayer.state)[0];
  const accepted = await act(turnPlayer.socket, 'playCard', { cardId: chosen, turnSeq }, guest, (s) => s.game.turnSeq > turnSeq);
  assert.equal(accepted.res.ok, true);
  assert.equal(accepted.state.game.trick.cards.length, 2);
  assert.equal(accepted.state.game.trick.cards[1].card.id, chosen);
  assert.notEqual(accepted.state.game.turnPlayerId, turnId);

  // --- host-only actions stay host-only while playing
  const guestId = gState.you.id;
  assert.match((await emitAck(guest, 'rematch', {})).error, /host/i);
  assert.match((await emitAck(guest, 'toLobby', {})).error, /host/i);
  assert.match((await emitAck(guest, 'kickPlayer', { playerId: guestId })).error, /host/i);
  assert.match((await emitAck(host, 'updateSettings', { settings: { turnTimer: 30 } })).error, /locked|starts/i);
  assert.match((await emitAck(host, 'kickPlayer', { playerId: guestId })).error, /lobby/i);

  for (const socket of [host, guest, third]) socket.close();
});

test('lobby: kick, host transfer, empty-throne claim on rejoin, and room cleanup', async () => {
  const { host, code, playerId: hostId, guests } = await makeRoom('Host', ['Guest', 'Third']);
  const [guest, third] = guests;

  // guest cannot kick
  assert.match((await emitAck(guest.socket, 'kickPlayer', { playerId: hostId })).error, /host/i);
  // host cannot kick themselves
  assert.match((await emitAck(host, 'kickPlayer', { playerId: hostId })).error, /yourself/i);

  // host kicks the guest: guest is notified and unbound
  const kickedNotice = nextEvent(guest.socket, 'kicked');
  const kickRes = await emitAck(host, 'kickPlayer', { playerId: guest.playerId });
  assert.equal(kickRes.ok, true);
  const notice = await kickedNotice;
  assert.match(notice.reason, /removed/i);
  assert.match((await emitAck(guest.socket, 'playCard', { cardId: 'x', turnSeq: 0 })).error, /not in a room/i);

  // host leaves while Third is online: host moves to Third immediately
  const hostLeftState = nextState(third.socket, (s) => s.players.length === 1 && s.you.isHost);
  const leaveRes = await emitAck(host, 'leaveRoom', {});
  assert.equal(leaveRes.ok, true);
  const last = await hostLeftState;
  assert.equal(last.you.id, third.playerId);
  assert.equal(last.you.isHost, true);
  assert.equal(roomManager.getRoom(code).hostId, third.playerId);

  // third (now host) is the last one: leaving deletes the room
  assert.equal((await emitAck(third.socket, 'leaveRoom', {})).ok, true);
  assert.equal(roomManager.getRoom(code), null);
  // a socket that already left cannot act on the closed room
  assert.match((await emitAck(third.socket, 'startGame', {})).error, /not in a room/i);

  host.close();
  guest.socket.close();
  third.socket.close();

  // --- a room whose players are all offline survives; the first one back claims an empty throne
  const solo = await makeRoom('Host2', ['Guest2']);
  const second = solo.guests[0];
  const guestOffline = nextState(solo.host, (s) => s.players.some((p) => !p.isYou && p.connected === false));
  second.socket.close();
  await guestOffline;
  assert.equal((await emitAck(solo.host, 'leaveRoom', {})).ok, true);
  const leftover = roomManager.getRoom(solo.code);
  assert.equal(leftover.players.length, 1);
  assert.equal(leftover.hostId, null);

  const back = connect();
  const claimed = nextState(back, (s) => s.you && s.you.id === second.playerId);
  const rejoin = await emitAck(back, 'rejoin', { code: solo.code, token: second.token });
  assert.equal(rejoin.ok, true, rejoin.error);
  const state = await claimed;
  assert.equal(state.you.isHost, true);
  assert.equal(state.canStart, false);
  assert.equal(roomManager.getRoom(solo.code).hostId, second.playerId);

  // room survives while someone is seated, and is deleted once the last player leaves
  assert.equal((await emitAck(back, 'leaveRoom', {})).ok, true);
  assert.equal(roomManager.getRoom(solo.code), null);

  solo.host.close();
  back.close();
});

test('reconnection: token restores seat and hand; a newer socket replaces the old one', async () => {
  const host = connect();
  const created = await emitAck(host, 'createRoom', { name: 'Host' });
  const guest = connect();
  const joined = await emitAck(guest, 'joinRoom', { code: created.code, name: 'Guest' });
  assert.equal(joined.ok, true);

  // turn off the timer so nobody auto-plays during this test
  assert.equal((await emitAck(host, 'updateSettings', { settings: { turnTimer: 0 } })).ok, true);
  const started = nextState(guest, (s) => s.phase === 'playing');
  assert.equal((await emitAck(host, 'startGame', {})).ok, true);
  const initial = await started;
  const originalHand = initial.game.you.hand.map((c) => c.id);
  const playerId = initial.you.id;

  // drop the connection: the seat stays, marked offline
  const offlinePromise = nextState(host, (s) => s.players.some((p) => p.id === playerId && p.connected === false));
  guest.close();
  const offline = await offlinePromise;
  assert.ok(offline.players.find((p) => p.id === playerId).cardCount > 0);
  // an offline seat still holds its cards; nothing is discarded on a blip
  assert.equal(offline.players.find((p) => p.id === playerId).cardCount, originalHand.length);

  // wrong token is rejected
  const imposter = connect();
  const bad = await emitAck(imposter, 'rejoin', { code: created.code, token: 'not-the-token' });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /session|seat|token|found/i);

  // correct token restores the exact seat and hand
  const revived = connect();
  const rejoinState = nextState(revived, (s) => s.phase === 'playing' && s.you && s.you.id === playerId);
  const rejoined = await emitAck(revived, 'rejoin', { code: created.code, token: joined.token });
  assert.equal(rejoined.ok, true);
  assert.equal(rejoined.playerId, playerId);
  const restored = await rejoinState;
  assert.deepEqual(restored.game.you.hand.map((c) => c.id), originalHand);
  assert.equal(restored.game.turnSeq, initial.game.turnSeq);

  // opening the same session elsewhere takes over and warns the previous socket
  const hijack = connect();
  const replacedNotice = nextEvent(revived, 'sessionReplaced');
  const takeoverState = nextState(hijack, (s) => s.you && s.you.id === playerId);
  const takeover = await emitAck(hijack, 'rejoin', { code: created.code, token: joined.token });
  assert.equal(takeover.ok, true);
  await replacedNotice;
  const hijackState = await takeoverState;
  assert.deepEqual(hijackState.game.you.hand.map((c) => c.id), originalHand);

  // the replaced socket can no longer act
  const staleAct = await emitAck(revived, 'playCard', { cardId: originalHand[0], turnSeq: hijackState.game.turnSeq });
  assert.equal(staleAct.ok, false);

  // closing the replaced socket must not mark the seat offline
  revived.close();
  await new Promise((r) => setTimeout(r, 300));
  const room = roomManager.getRoom(created.code);
  const seat = room.players.find((p) => p.id === playerId);
  assert.equal(seat.connected, true);
  assert.equal(seat.socketId, hijack.id);
  const afterClose = await refreshState(hijack, (s) => s.phase === 'playing');
  assert.equal(afterClose.players.find((p) => p.id === playerId).connected, true);
  assert.equal(roomManager.getRoom(created.code).players.find((p) => p.id === playerId).connected, true);

  // skipOffline only works while the current player is offline
  assert.match((await emitAck(host, 'skipOffline', {})).error, /online/i);

  host.close();
  hijack.close();
  imposter.close();
});

test('a full game over sockets reaches a donkey while card conservation holds', { timeout: 30000 }, async () => {
  const host = connect();
  const created = await emitAck(host, 'createRoom', { name: 'AutoHost' });
  const guests = [];
  for (const name of ['AutoTwo', 'AutoThree']) {
    const s = connect();
    const ack = await emitAck(s, 'joinRoom', { code: created.code, name });
    assert.equal(ack.ok, true, ack.error);
    guests.push({ socket: s, ...ack });
  }
  const fresh = await refreshState(host, (s) => s.phase === 'lobby' && s.players.length === 3);
  assert.equal(fresh.players.filter((p) => p.isYou).length, 1);
  assert.equal((await emitAck(host, 'updateSettings', { settings: { turnTimer: 0, deckMode: 'auto' } })).ok, true);

  const seats = new Map();
  seats.set(created.playerId, { socket: host, name: 'AutoHost', done: -1, pending: false });
  for (const g of guests) seats.set(g.playerId, { socket: g.socket, name: g.name, done: -1, pending: false });

  const allStates = [];
  let gameOverEvent = null;
  let endedState = null;
  let totalCards = 0;
  let rejections = 0;

  let invariantError = null;

  const finish = new Promise((resolve, reject) => {
    const guard = setTimeout(() => {
      clearInterval(settle);
      const peek = host._lastState && host._lastState.game;
      const summary = peek
        ? `phase=${peek.phase} turn=${peek.turnPlayerId} seq=${peek.turnSeq} table=${peek.trick ? peek.trick.cards.length : '-'} rejections=${rejections} counts=${peek.players.map((p) => p.cardCount).join('/')} pending=${[...seats.values()].map((s) => s.pending)} done=${[...seats.values()].map((s) => s.done)} ended=${Boolean(endedState)} gameOver=${Boolean(gameOverEvent)} inv=${invariantError && invariantError.message}`
        : 'no state received';
      reject(new Error(`game did not finish in time: ${summary}`));
    }, 12000);
    const settle = setInterval(() => {
      if (invariantError) {
        clearInterval(settle);
        clearTimeout(guard);
        reject(invariantError);
        return;
      }
      if (gameOverEvent && endedState) {
        clearInterval(settle);
        clearTimeout(guard);
        resolve();
      }
    }, 50);
  });
  finish.catch(() => {}); // avoid an unhandled rejection if it fails before we await it

  function check(st) {
    const g = st.game;
    if (!g || invariantError) return;
    if (st.phase === 'playing') {
      // conservation: hands + discard pile + cards on the table == full shoe
      const held = g.players.reduce((sum, p) => sum + p.cardCount, 0);
      const onTable = g.trick ? g.trick.cards.length : 0;
      const expected = 52 * g.deckCount;
      if (held + g.discardCount + onTable !== expected) {
        invariantError = new Error(`card conservation broken: ${held}+${g.discardCount}+${onTable} != ${expected}`);
        return;
      }
      // the visible own hand always matches the seat's card count
      const mine = g.players.find((p) => p.id === st.you.id);
      if (!mine || mine.cardCount !== g.you.hand.length) {
        invariantError = new Error('personal hand length mismatch');
      }
    }
  }

  for (const [id, seat] of seats) {
    seat.socket.on('state', (st) => {
      allStates.push(st);
      check(st);
      if (st.phase === 'ended') {
        endedState = st;
        totalCards = 52 * st.game.deckCount;
      }
      const g = st.game;
      if (!g || st.phase !== 'playing' || g.turnPlayerId !== id) return;
      if (seat.pending || seat.done === g.turnSeq) return;
      seat.pending = true;
      // choose a legal card: follow suit if possible, otherwise anything
      const legal = legalCardIds(st);
      const cardId = legal[Math.floor(Math.random() * legal.length)];
      const seq = g.turnSeq;
      // a tiny pause mimics human pacing and keeps the test from turning into a load test
      setTimeout(() => {
        if (seat.done === seq) return;
        seat.socket.emit('playCard', { cardId, turnSeq: seq }, (res) => {
          seat.pending = false;
          if (res && res.ok) {
            seat.done = seq;
          } else {
            rejections += 1;
            invariantError = invariantError || new Error(`playCard rejected: ${res && res.error}`);
          }
        });
      }, 25);
    });
    seat.socket.on('gameEvent', (ev) => {
      if (ev.type === 'gameOver') gameOverEvent = ev;
    });
  }

  const started = nextState(host, (s) => s.phase === 'playing');
  assert.equal((await emitAck(host, 'startGame', {})).ok, true);
  await started;

  await finish;

  assert.ok(endedState, 'everyone should have received the ended state');
  const g = endedState.game;
  assert.equal(endedState.phase, 'ended');
  assert.ok(g.donkeyId, 'a donkey must be crowned');
  assert.ok(g.players.some((p) => p.id === g.donkeyId));
  assert.ok(gameOverEvent && gameOverEvent.donkeyId === g.donkeyId);

  // At the end only the donkey may still hold cards, everyone else shed them.
  for (const p of g.players) {
    if (p.id === g.donkeyId) assert.ok(p.cardCount > 0, 'the donkey still holds cards');
    else assert.equal(p.cardCount, 0, `${p.name} should have emptied their hand`);
  }
  const heldAtEnd = g.players.reduce((sum, p) => sum + p.cardCount, 0);
  assert.equal(heldAtEnd + g.discardCount, totalCards, 'all cards accounted for at game over');

  // no opponent hand ever appeared in any state delivered over the wire
  for (const st of allStates) {
    if (!st.game) continue;
    for (const p of st.game.players) assert.ok(!('hand' in p));
    if (st.game.you) assert.ok(st.game.you.hand.length === st.game.players.find((p) => p.id === st.you.id).cardCount);
  }

  // host rematch starts a fresh round with the same seats
  const newRound = nextState(host, (s) => s.phase === 'playing' && s.game.trickNumber === 1 && s.game.discardCount === 0 && s.game.you.hand.length > 0);
  const rematchRes = await emitAck(host, 'rematch', {});
  assert.equal(rematchRes.ok, true);
  const freshRound = await newRound;
  assert.equal(freshRound.game.phase, 'playing');
  assert.equal(freshRound.game.turnPlayerId !== undefined && freshRound.game.turnPlayerId !== null, true);
  assert.equal(freshRound.game.trick.cards[0].card.id, 'S-A-0');
  assert.equal(
    freshRound.game.players.reduce((sum, p) => sum + p.cardCount, 0) + freshRound.game.trick.cards.length,
    52 * freshRound.game.deckCount,
  );

  // shut sockets politely
  host.close();
  for (const g2 of guests) g2.socket.close();
});

// ------------------------------------------- last-card request over sockets

const testCard = (suit, rank) => ({ id: `${suit}-${rank}`, suit, rank });

/** White-box rig: put a live room's engine into a known trick (hands are fixed). */
function rigPlayingState(room, hands, leaderId) {
  const game = room.game;
  const ids = room.players.slice().sort((a, b) => a.seat - b.seat).map((p) => p.id);
  const idx = ids.indexOf(leaderId);
  const expected = [...ids.slice(idx), ...ids.slice(0, idx)];
  for (const p of room.players) {
    p.hand = (hands[p.id] || []).slice();
    p.safe = false;
    p.left = false;
    p.place = null;
    p.connected = true;
  }
  game.phase = 'playing';
  room.phase = 'playing';
  game.trickNumber = 1;
  game.trick = {
    leaderId,
    leadSuit: null,
    cards: [],
    expected,
    dangerPlayerId: null,
    dangerRankValue: 0,
    isFirstTrick: false,
  };
  game.turnPlayerId = leaderId;
  game.turnSeq = (game.turnSeq || 0) + 1;
  game.turnDeadline = null;
  game.discardCount = 0;
  game.donkeyId = null;
  game.placements = [];
  game.pendingAsk = null;
  game.askDeadline = null;
  game.askUsedSeq = null;
  game.resolving = null;
  game.drainEvents();
  roomManager.afterGameChange(room);
  return game;
}

test('last-card request: ask, respond, placement and timeout callback over sockets', async () => {
  const { host, guests, code, playerId: hostId } = await makeRoom('Asker', ['Target', 'Third']);
  const target = guests[0];
  const third = guests[1];
  const targetId = target.playerId;
  const thirdId = third.playerId;

  const started = nextState(host, (s) => s.phase === 'playing');
  assert.equal((await emitAck(host, 'startGame', {})).ok, true);
  await started;
  const room = roomManager.getRoom(code);

  // --- next player holds two cards: the server refuses the ask
  rigPlayingState(room, {
    [hostId]: [testCard('S', 'A'), testCard('H', '4')],
    [targetId]: [testCard('D', '5'), testCard('D', '6')],
    [thirdId]: [testCard('S', 'K'), testCard('H', '9')],
  }, hostId);
  let st = await refreshState(host);
  assert.equal(st.game.you.askTargetId, null);
  let res = await emitAck(host, 'askLastCard', {});
  assert.equal(res.ok, false);
  assert.match(res.error, /next player/i);

  // --- next player has exactly one card
  rigPlayingState(room, {
    [hostId]: [testCard('S', 'A'), testCard('H', '4')],
    [targetId]: [testCard('D', '5')],
    [thirdId]: [testCard('S', 'K'), testCard('H', '9')],
  }, hostId);
  st = await refreshState(host);
  assert.equal(st.phase, 'playing');
  assert.equal(st.game.you.askTargetId, targetId);
  const targetView = await refreshState(target.socket);
  assert.equal(targetView.game.you.askTargetId, null);

  // not the asker's turn -> rejected
  res = await emitAck(target.socket, 'askLastCard', {});
  assert.equal(res.ok, false);
  assert.match(res.error, /not your turn/i);

  // the asker asks
  const askedEv = nextEvent(third.socket, 'gameEvent', (e) => e.type === 'lastCardAsked');
  const pendingP = nextState(host, (s) => Boolean(s.game.pendingAsk));
  res = await emitAck(host, 'askLastCard', {});
  assert.equal(res.ok, true);
  assert.equal(res.targetId, targetId);
  const pendingState = await pendingP;
  assert.deepEqual(pendingState.game.pendingAsk, {
    askerId: hostId,
    targetId,
    deadline: res.deadline,
  });
  assert.equal(pendingState.game.you.askTargetId, null);
  const askedEvent = await askedEv;
  assert.equal(askedEvent.askerId, hostId);
  assert.equal(askedEvent.targetId, targetId);

  const targetPending = await refreshState(target.socket);
  assert.equal(targetPending.game.pendingAsk.targetId, targetId);

  // nobody may play while the request is open
  const seq = pendingState.game.turnSeq;
  const blocked = await emitAck(host, 'playCard', { cardId: 'S-A', turnSeq: seq });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /last-card request/i);

  // only the target may answer
  const wrong = await emitAck(third.socket, 'respondAsk', { give: true });
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /not for you/i);

  // target hands over the last card
  const responseEv = nextEvent(host, 'gameEvent', (e) => e.type === 'lastCardResponse');
  const givenEv = nextEvent(third.socket, 'gameEvent', (e) => e.type === 'lastCardGiven');
  const safeEv = nextEvent(host, 'gameEvent', (e) => e.type === 'playerSafe');
  const gaveP = nextState(host, (s) => !s.game.pendingAsk && s.game.placements.length === 1);
  res = await emitAck(target.socket, 'respondAsk', { give: true });
  assert.equal(res.ok, true);
  assert.equal(res.gave, true);
  const gaveState = await gaveP;

  const targetAfter = gaveState.game.players.find((p) => p.id === targetId);
  assert.equal(targetAfter.safe, true);
  assert.equal(targetAfter.place, 1);
  assert.equal(targetAfter.cardCount, 0);
  assert.deepEqual(gaveState.game.placements, [targetId]);
  assert.equal(gaveState.game.turnPlayerId, hostId);
  assert.equal(gaveState.game.turnSeq, seq);
  assert.equal(gaveState.game.you.hand.length, 3);
  assert.ok(gaveState.game.you.hand.some((c) => c.id === 'D-5'));

  const responseEvent = await responseEv;
  assert.equal(responseEvent.gave, true);
  assert.equal(responseEvent.timedOut, false);
  const givenEvent = await givenEv;
  assert.equal(givenEvent.askerId, hostId);
  assert.equal(givenEvent.targetId, targetId);
  assert.equal(givenEvent.card.id, 'D-5');
  const safeEvent = await safeEv;
  assert.equal(safeEvent.playerId, targetId);
  assert.equal(safeEvent.place, 1);
  assert.equal(safeEvent.reason, 'gaveLastCard');

  const targetSafe = await refreshState(target.socket);
  assert.equal(targetSafe.game.you.safe, true);
  assert.equal(targetSafe.game.you.place, 1);
  assert.equal(targetSafe.game.you.hand.length, 0);

  // once per turn, even though the asker keeps the turn
  res = await emitAck(host, 'askLastCard', {});
  assert.equal(res.ok, false);
  assert.match(res.error, /once per turn/i);

  // asker plays on; the now-safe giver is skipped and play moves to the third seat
  const nextTurn = nextState(host, (s) => s.game.turnPlayerId === thirdId);
  assert.equal((await emitAck(host, 'playCard', { cardId: 'S-A', turnSeq: seq })).ok, true);
  const afterPlay = await nextTurn;
  assert.equal(afterPlay.game.turnPlayerId, thirdId);
  assert.deepEqual(afterPlay.game.trick.cards.map((c) => c.playerId), [hostId]);

  // --- a request that times out is auto-declined (the room timer callback)
  rigPlayingState(room, {
    [hostId]: [testCard('S', 'A'), testCard('H', '4')],
    [targetId]: [testCard('D', '5')],
    [thirdId]: [testCard('S', 'K'), testCard('H', '9')],
  }, hostId);
  await refreshState(host);
  const pendingP2 = nextState(host, (s) => Boolean(s.game.pendingAsk));
  res = await emitAck(host, 'askLastCard', {});
  assert.equal(res.ok, true);
  const pending2 = await pendingP2;

  const timeoutEv = nextEvent(host, 'gameEvent', (e) => e.type === 'lastCardResponse' && e.timedOut === true);
  const declinedP = nextState(host, (s) => !s.game.pendingAsk && s.game.turnPlayerId === hostId);
  roomManager.handleAskTimeout(room, pending2.game.turnSeq, targetId);
  const declinedState = await declinedP;
  const timeoutEvent = await timeoutEv;
  assert.equal(timeoutEvent.gave, false);
  assert.equal(timeoutEvent.targetId, targetId);

  const targetKept = declinedState.game.players.find((p) => p.id === targetId);
  assert.equal(targetKept.safe, false);
  assert.equal(targetKept.place, null);
  assert.equal(targetKept.cardCount, 1);
  assert.deepEqual(declinedState.game.placements, []);
  assert.equal(declinedState.game.turnPlayerId, hostId);
  assert.equal(declinedState.game.turnSeq, pending2.game.turnSeq);
  assert.equal(declinedState.game.you.hand.length, 2);
  assert.equal(declinedState.game.you.askTargetId, null, 'the once-per-turn ask is spent');

  // stale timeout callbacks are harmless no-ops
  roomManager.handleAskTimeout(room, pending2.game.turnSeq, targetId);
  res = await emitAck(host, 'askLastCard', {});
  assert.equal(res.ok, false);
  assert.match(res.error, /once per turn/i);
});

// ------------------------------------------- trick reveal pause over sockets

test('every player receives the final trick card before the trick is discarded', async () => {
  const { host, guests, code, playerId: aId } = await makeRoom('A', ['B', 'C']);
  const b = guests[0];
  const c = guests[1];
  const bId = b.playerId;
  const cId = c.playerId;
  const started = nextState(host, (s) => s.phase === 'playing');
  assert.equal((await emitAck(host, 'startGame', {})).ok, true);
  await started;
  const room = roomManager.getRoom(code);

  const prevNormal = process.env.KATTHE_TRICK_REVEAL_MS;
  const prevCut = process.env.KATTHE_TOCHOO_REVEAL_MS;
  process.env.KATTHE_TRICK_REVEAL_MS = '450';
  process.env.KATTHE_TOCHOO_REVEAL_MS = '450';
  try {
    rigPlayingState(room, {
      [aId]: [testCard('S', '2'), testCard('H', '4')],
      [bId]: [testCard('S', 'K'), testCard('H', '2')],
      [cId]: [testCard('S', '3'), testCard('D', '4')],
    }, aId);
    const fresh = await refreshState(host);
    assert.equal(fresh.game.turnPlayerId, aId);

    let watched = nextState(host, (s) => s.game.trick.cards.length === 1);
    assert.equal((await emitAck(host, 'playCard', { cardId: 'S-2', turnSeq: fresh.game.turnSeq })).ok, true);
    const afterA = await watched;
    assert.equal(afterA.game.turnPlayerId, bId);

    watched = nextState(host, (s) => s.game.trick.cards.length === 2);
    assert.equal((await emitAck(b.socket, 'playCard', { cardId: 'S-K', turnSeq: afterA.game.turnSeq })).ok, true);
    const afterB = await watched;
    assert.equal(afterB.game.turnPlayerId, cId);

    // C plays the last card: all three sockets must receive a state that still
    // has all three cards on the table, with nothing discarded yet.
    const heldOn = (sock) => nextState(sock, (s) => s.game.trick.cards.length === 3 && Boolean(s.game.resolving));
    const heldA = heldOn(host);
    const heldB = heldOn(b.socket);
    const heldC = heldOn(c.socket);
    const seqC = afterB.game.turnSeq;
    const res = await emitAck(c.socket, 'playCard', { cardId: 'S-3', turnSeq: seqC });
    assert.equal(res.ok, true, res.error);
    const [forA, forB, forC] = await Promise.all([heldA, heldB, heldC]);

    for (const st of [forA, forB, forC]) {
      const g = st.game;
      assert.equal(st.phase, 'playing');
      assert.deepEqual(g.trick.cards.map((x) => x.card.id), ['S-2', 'S-K', 'S-3']);
      assert.equal(g.trick.cards[2].playerId, cId, "c's card is visible to everyone");
      assert.equal(g.discardCount, 0, 'the trick is not discarded in the same broadcast');
      assert.equal(g.resolving.kind, 'normal');
      assert.equal(g.resolving.winnerId, bId);
      assert.equal(g.turnPlayerId, null);
      assert.ok(g.resolving.resolveAt > Date.now(), 'resolveAt is still in the future');
    }

    // After the beat, the trick is discarded and the winner leads the next one.
    const settledP = nextState(host, (s) => s.game.trickNumber === 2 && !s.game.resolving, 3000);

    // Trying to rush the next card while the trick settles is rejected.
    const rushed = await emitAck(b.socket, 'playCard', { cardId: 'H-2', turnSeq: seqC });
    assert.equal(rushed.ok, false);
    assert.match(rushed.error, /settl/i);

    const settled = await settledP;
    assert.equal(settled.game.discardCount, 3);
    assert.equal(settled.game.trick.cards.length, 0);
    assert.equal(settled.game.turnPlayerId, bId);
    assert.equal(settled.game.resolving, null);

    // A cut trick works the same way: the cutting card stays visible first.
    await new Promise((r) => setTimeout(r, 120));
    rigPlayingState(room, {
      [aId]: [testCard('S', '2'), testCard('H', '4')],
      [bId]: [testCard('S', 'K'), testCard('D', '2'), testCard('D', '3')],
      [cId]: [testCard('H', '3'), testCard('D', '4')],
    }, aId);
    const fresh2 = await refreshState(host);
    let step = nextState(host, (s) => s.game.trick.cards.some((x) => x.card.id === 'S-2'));
    assert.equal((await emitAck(host, 'playCard', { cardId: 'S-2', turnSeq: fresh2.game.turnSeq })).ok, true);
    const cutA = await step;
    step = nextState(host, (s) => s.game.trick.cards.some((x) => x.card.id === 'S-K'));
    assert.equal((await emitAck(b.socket, 'playCard', { cardId: 'S-K', turnSeq: cutA.game.turnSeq })).ok, true);
    const cutB = await step;
    const cutHeld = nextState(b.socket, (s) => s.game.trick.cards.length === 3 && Boolean(s.game.resolving));
    const cutRes = await emitAck(c.socket, 'playCard', { cardId: 'H-3', turnSeq: cutB.game.turnSeq });
    assert.equal(cutRes.ok, true, cutRes.error);
    const cutState = (await cutHeld).game;
    assert.equal(cutState.resolving.kind, 'tochoo');
    assert.equal(cutState.trick.cards.length, 3, 'the cutting card is on show before the pickup');
    assert.equal(cutState.players.find((p) => p.id === bId).cardCount, 2, 'picker has not picked up yet');
    const afterCut = await nextState(b.socket, (s) => s.game.trickNumber === 2 && !s.game.resolving, 3000);
    assert.deepEqual(afterCut.game.trick.cards, []);
    assert.equal(afterCut.game.players.find((p) => p.id === bId).cardCount, 5, 'picker collected all three cards');
  } finally {
    if (prevNormal === undefined) delete process.env.KATTHE_TRICK_REVEAL_MS;
    else process.env.KATTHE_TRICK_REVEAL_MS = prevNormal;
    if (prevCut === undefined) delete process.env.KATTHE_TOCHOO_REVEAL_MS;
    else process.env.KATTHE_TOCHOO_REVEAL_MS = prevCut;
  }

  host.close();
  b.socket.close();
  c.socket.close();
});

// --------------------------------------------------- voice chat over sockets

test('voice chat: flags broadcast on join/leave/disconnect and signals relay only between voice seats', async () => {
  const { host, guests, playerId: hostId } = await makeRoom('Mic1', ['Mic2', 'Silent']);
  const mic2 = guests[0];
  const silent = guests[1];
  const mic2Id = mic2.playerId;
  const silentId = silent.playerId;

  const inbox = { host: [], mic2: [], silent: [] };
  host.on('voiceSignal', (d) => inbox.host.push(d));
  mic2.socket.on('voiceSignal', (d) => inbox.mic2.push(d));
  silent.socket.on('voiceSignal', (d) => inbox.silent.push(d));
  const settle = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));

  // nobody is in voice yet -> signals are dropped
  host.emit('voiceSignal', { to: mic2Id, data: { type: 'offer', sdp: 'x' } });
  await settle();
  assert.equal(inbox.mic2.length, 0);

  // mic2 joins voice; the flag is broadcast to everyone
  const mic2Joined = nextState(host, (s) => s.players.find((p) => p.id === mic2Id).voice === true);
  assert.equal((await emitAck(mic2.socket, 'voiceJoin', {})).ok, true);
  const st1 = await mic2Joined;
  assert.equal(st1.players.find((p) => p.id === mic2Id).voice, true);
  const mic2View = await refreshState(mic2.socket);
  assert.equal(mic2View.you.voice, true);
  assert.equal(mic2View.players.find((p) => p.id === hostId).voice, false);

  // only one side in voice -> nothing is relayed in either direction
  host.emit('voiceSignal', { to: mic2Id, data: { type: 'offer', sdp: 'x' } });
  mic2.socket.emit('voiceSignal', { to: hostId, data: { type: 'offer', sdp: 'x' } });
  await settle();
  assert.equal(inbox.mic2.length, 0);
  assert.equal(inbox.host.length, 0);

  // host joins too
  const hostJoined = nextState(mic2.socket, (s) => s.players.find((p) => p.id === hostId).voice === true);
  assert.equal((await emitAck(host, 'voiceJoin', {})).ok, true);
  await hostJoined;

  // offer / answer / candidate are relayed with the sender's seat id
  let relayed = nextEvent(host, 'voiceSignal');
  mic2.socket.emit('voiceSignal', { to: hostId, data: { type: 'offer', sdp: 'v=0 offer' } });
  let got = await relayed;
  assert.equal(got.fromId, mic2Id);
  assert.deepEqual(got.data, { type: 'offer', sdp: 'v=0 offer' });

  relayed = nextEvent(mic2.socket, 'voiceSignal');
  host.emit('voiceSignal', { to: mic2Id, data: { type: 'answer', sdp: 'v=0 answer' } });
  got = await relayed;
  assert.equal(got.fromId, hostId);
  assert.deepEqual(got.data, { type: 'answer', sdp: 'v=0 answer' });

  relayed = nextEvent(host, 'voiceSignal');
  mic2.socket.emit('voiceSignal', { to: hostId, data: { type: 'candidate', candidate: { candidate: 'candidate:1' } } });
  got = await relayed;
  assert.equal(got.fromId, mic2Id);
  assert.equal(got.data.type, 'candidate');

  // the third seat never joined voice: it receives nothing and its signals are dropped
  host.emit('voiceSignal', { to: silentId, data: { type: 'offer', sdp: 'x' } });
  silent.socket.emit('voiceSignal', { to: hostId, data: { type: 'offer', sdp: 'x' } });
  await settle();
  assert.equal(inbox.silent.length, 0);
  assert.equal(inbox.host.length, 2, 'only mic2→host offer + candidate arrived');
  assert.equal(inbox.mic2.length, 1, 'only host→mic2 answer arrived');

  // bogus types, oversized payloads, self-addressed and unknown seats are ignored
  const beforeHost = inbox.host.length;
  mic2.socket.emit('voiceSignal', { to: hostId, data: { type: 'bogus' } });
  mic2.socket.emit('voiceSignal', { to: hostId, data: { type: 'offer', sdp: 'x'.repeat(21000) } });
  mic2.socket.emit('voiceSignal', { to: mic2Id, data: { type: 'offer', sdp: 'self' } });
  mic2.socket.emit('voiceSignal', { to: 'no-such-seat', data: { type: 'offer', sdp: 'x' } });
  await settle();
  assert.equal(inbox.host.length, beforeHost);

  // leaving voice clears the flag and stops the relay in both directions
  const mic2Left = nextState(host, (s) => s.players.find((p) => p.id === mic2Id).voice === false);
  assert.equal((await emitAck(mic2.socket, 'voiceLeave', {})).ok, true);
  await mic2Left;
  host.emit('voiceSignal', { to: mic2Id, data: { type: 'offer', sdp: 'after leave' } });
  mic2.socket.emit('voiceSignal', { to: hostId, data: { type: 'offer', sdp: 'after leave' } });
  await settle();
  assert.equal(inbox.mic2.length, 1);
  assert.equal(inbox.host.length, beforeHost);

  // disconnecting drops the seat out of voice automatically
  const mic2Back = nextState(host, (s) => s.players.find((p) => p.id === mic2Id).voice === true);
  assert.equal((await emitAck(mic2.socket, 'voiceJoin', {})).ok, true);
  await mic2Back;
  const mic2Dropped = nextState(host, (s) => {
    const p = s.players.find((x) => x.id === mic2Id);
    return p && p.voice === false && p.connected === false;
  });
  mic2.socket.close();
  const afterDrop = await mic2Dropped;
  assert.equal(afterDrop.players.find((p) => p.id === mic2Id).voice, false);

  // host leaves voice as well; the silent seat sees it
  const hostLeft = nextState(silent.socket, (s) => s.players.find((p) => p.id === hostId).voice === false);
  assert.equal((await emitAck(host, 'voiceLeave', {})).ok, true);
  await hostLeft;

  // leaving voice when not in voice is harmless
  assert.equal((await emitAck(host, 'voiceLeave', {})).ok, true);
});

// -------------------------------------------------------- voice packs

/** Minimal valid PCM WAV clip for upload tests. */
function tinyWav(freq = 440) {
  const sr = 8000;
  const n = 400;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0, 'latin1');
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8, 'latin1');
  buf.write('fmt ', 12, 'latin1');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'latin1');
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i += 1) {
    buf.writeInt16LE(Math.round(Math.sin((i / sr) * 2 * Math.PI * freq) * 8000), 44 + i * 2);
  }
  return buf;
}

test('voice packs: developer-only upload, audio serving, and room playback', async () => {
  const { host, guests, playerId: hostId } = await makeRoom('PackHost', ['PackGuest']);
  const guest = guests[0];
  const hostId2 = hostId;

  // --- seed packs ship with the server and appear in room state + catalog
  const lobby = await refreshState(host);
  const seedIds = (lobby.voicePacks || []).map((p) => p.id);
  assert.ok(seedIds.includes('seed-sad-trombone'));
  assert.ok(seedIds.includes('seed-drumroll'));
  const seed = lobby.voicePacks.find((p) => p.id === 'seed-sad-trombone');
  assert.equal(seed.name, 'Sad Trombone');
  assert.equal(seed.audioUrl, '/voice-packs/seed-sad-trombone/audio');
  for (const pack of lobby.voicePacks) {
    assert.deepEqual(Object.keys(pack).sort(), ['audioUrl', 'id', 'name']);
  }

  const catalog = await (await fetch(`${baseUrl}/api/voice-packs`)).json();
  assert.equal(catalog.ok, true);
  assert.ok(catalog.packs.some((p) => p.id === 'seed-drumroll' && p.name === 'Drumroll'));

  const seedAudio = await fetch(`${baseUrl}${seed.audioUrl}`);
  assert.equal(seedAudio.status, 200);
  assert.match(seedAudio.headers.get('content-type') || '', /audio\/wav/i);
  const seedBytes = Buffer.from(await seedAudio.arrayBuffer());
  assert.equal(seedBytes.subarray(0, 4).toString('latin1'), 'RIFF');
  assert.ok(seedBytes.length > 10000);

  const wav = tinyWav(660);
  const postPack = (headers, body, name = 'Air Horn') => fetch(
    `${baseUrl}/api/voice-packs?name=${encodeURIComponent(name)}`,
    { method: 'POST', headers, body },
  );

  // --- without a configured developer secret, adding is turned off
  const savedDev = process.env.DEV_TOKEN;
  process.env.DEV_TOKEN = '';
  const offRes = await postPack({ 'Content-Type': 'audio/wav', 'X-Dev-Token': 'test-dev-secret' }, wav);
  assert.equal(offRes.status, 503);
  process.env.DEV_TOKEN = savedDev;

  // --- non-developers are rejected
  const noKey = await postPack({ 'Content-Type': 'audio/wav' }, wav);
  assert.equal(noKey.status, 403);
  assert.match((await noKey.json()).error, /developer/i);

  const badKey = await postPack({ 'Content-Type': 'audio/wav', 'X-Dev-Token': 'nope' }, wav);
  assert.equal(badKey.status, 403);
  assert.match((await badKey.json()).error, /developer/i);

  // --- the developer key alone is not enough: the bytes must be real audio
  const notAudio = await postPack(
    { 'Content-Type': 'audio/mpeg', 'X-Dev-Token': 'test-dev-secret' },
    Buffer.from('this is definitely not an audio file at all'),
  );
  assert.equal(notAudio.status, 415);
  assert.match((await notAudio.json()).error, /audio/i);

  const wrongType = await postPack(
    { 'Content-Type': 'text/plain', 'X-Dev-Token': 'test-dev-secret' },
    wav,
  );
  assert.equal(wrongType.status, 415);

  const noName = await postPack(
    { 'Content-Type': 'audio/wav', 'X-Dev-Token': 'test-dev-secret' },
    wav,
    '   ',
  );
  assert.equal(noName.status, 400);

  // --- the developer adds a pack: name + audio are stored together
  const addedStateP = nextState(host, (s) => (s.voicePacks || []).some((p) => p.name === 'Air Horn'));
  const added = await postPack(
    { 'Content-Type': 'audio/wav', 'X-Dev-Token': 'test-dev-secret' },
    wav,
  );
  assert.equal(added.status, 201);
  const addedBody = await added.json();
  assert.equal(addedBody.ok, true);
  assert.equal(addedBody.pack.name, 'Air Horn');
  assert.match(addedBody.pack.id, /^p_[a-f0-9]{10}$/);
  assert.equal(addedBody.pack.audioUrl, `/voice-packs/${addedBody.pack.id}/audio`);
  const aired = await addedStateP;
  assert.ok(aired.voicePacks.some((p) => p.id === addedBody.pack.id && p.name === 'Air Horn'));

  const dup = await postPack({ 'Content-Type': 'audio/wav', 'X-Dev-Token': 'test-dev-secret' }, wav, 'air horn');
  assert.equal(dup.status, 409);

  const clip = await fetch(`${baseUrl}${addedBody.pack.audioUrl}`);
  assert.equal(clip.status, 200);
  assert.match(clip.headers.get('content-type') || '', /audio\/wav/i);
  assert.deepEqual(Buffer.from(await clip.arrayBuffer()), wav);

  const missing = await fetch(`${baseUrl}/voice-packs/p_doesnotexist/audio`);
  assert.equal(missing.status, 404);

  // --- players trigger packs during a game; the room hears the name + audio
  const inLobby = await emitAck(host, 'voicePack', { packId: addedBody.pack.id });
  assert.equal(inLobby.ok, false);
  assert.match(inLobby.error, /during a game/i);

  const playingP = nextState(host, (s) => s.phase === 'playing');
  assert.equal((await emitAck(host, 'startGame', {})).ok, true);
  await playingP;

  const stranger = connect();
  const noRoom = await emitAck(stranger, 'voicePack', { packId: addedBody.pack.id });
  assert.equal(noRoom.ok, false);
  assert.match(noRoom.error, /not in a room/i);
  stranger.close();

  const unknown = await emitAck(host, 'voicePack', { packId: 'no-such-pack' });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /not available/i);

  await new Promise((r) => setTimeout(r, 950));
  const heard = nextEvent(guest.socket, 'voicePack');
  const played = await emitAck(host, 'voicePack', { packId: addedBody.pack.id });
  assert.equal(played.ok, true, played.error);
  const broadcast = await heard;
  assert.equal(broadcast.playerId, hostId2);
  assert.equal(broadcast.name, 'PackHost');
  assert.deepEqual(broadcast.pack, {
    id: addedBody.pack.id,
    name: 'Air Horn',
    audioUrl: addedBody.pack.audioUrl,
  });
  assert.equal(typeof broadcast.ts, 'number');

  const tooFast = await emitAck(host, 'voicePack', { packId: addedBody.pack.id });
  assert.equal(tooFast.ok, false);
  assert.match(tooFast.error, /easy there/i);

  host.close();
  guest.socket.close();
});
