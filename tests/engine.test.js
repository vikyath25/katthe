'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { GameEngine } = require('../server/gameEngine');
const { buildDeck, shuffle, decksForPlayerCount } = require('../server/deck');
const { DEFAULT_SETTINGS } = require('../server/constants');

const card = (suit, rank, deck = 0) => ({
  id: deck ? `${suit}-${rank}-${deck}` : `${suit}-${rank}`,
  suit,
  rank,
});

function makeRoom(n, settings = {}) {
  const players = Array.from({ length: n }, (_, i) => ({
    id: `p${i}`,
    token: `secret-token-${i}`,
    name: `Player ${i}`,
    seat: i,
    socketId: `sock-${i}`,
    connected: true,
    safe: false,
    left: false,
    place: null,
    voice: false,
    hand: [],
  }));
  return {
    code: 'ABCDE',
    hostId: 'p0',
    phase: 'lobby',
    settings: { ...DEFAULT_SETTINGS, ...settings },
    players,
  };
}

function setupTrick(game, { hands, leader = 'p0', isFirst = false, turnSeq = 10 }) {
  game.resolving = null;
  game.pendingAsk = null;
  game.askDeadline = null;
  for (const [id, cards] of Object.entries(hands)) {
    const p = game.playerById(id);
    p.hand = cards;
    p.safe = false;
  }
  const ids = game.players.filter((p) => !p.left).map((p) => p.id);
  const idx = ids.indexOf(leader);
  const expected = [...ids.slice(idx), ...ids.slice(0, idx)];

  game.phase = 'playing';
  game.trickNumber = 1;
  game.trick = {
    leaderId: leader,
    leadSuit: null,
    cards: [],
    expected,
    dangerPlayerId: null,
    dangerRankValue: 0,
    isFirstTrick: isFirst,
  };
  game.turnPlayerId = leader;
  game.turnSeq = turnSeq;
  game.turnDeadline = null;
  game.discardCount = 0;
  game.donkeyId = null;
}

/** Let the reveal beat for a completed trick finish (synchronously in tests). */
function settle(game) {
  assert.ok(game.resolving, 'a completed trick should be held on the table first');
  const res = game.finishResolve();
  assert.equal(res.ok, true);
  return res;
}

test('deck scaling follows Math.ceil(players / 6)', () => {
  assert.equal(decksForPlayerCount(2), 1);
  assert.equal(decksForPlayerCount(6), 1);
  assert.equal(decksForPlayerCount(7), 2);
  assert.equal(decksForPlayerCount(12), 2);
  assert.equal(decksForPlayerCount(13), 3);
  assert.equal(decksForPlayerCount(25), 5);
});

test('multi-deck build and shuffle keep every card unique', () => {
  const deck = buildDeck(3);
  assert.equal(deck.length, 156);
  assert.equal(new Set(deck.map((c) => c.id)).size, 156);

  const before = deck.map((c) => c.id).sort();
  shuffle(deck);
  const after = deck.map((c) => c.id).sort();
  assert.deepEqual(after, before);
  assert.notDeepEqual(deck.map((c) => c.id), before);
});

test('start deals every card, opens with the Ace of Spades, and hides other hands', () => {
  const room = makeRoom(3);
  const game = new GameEngine(room);
  const result = game.start();

  assert.equal(result.ok, true);
  assert.equal(game.deckCount, 1);
  assert.equal(game.phase, 'playing');
  assert.equal(result.openingCardId, 'S-A-0');
  // The Ace of Spades is on the table as card #1, played by its holder; the
  // 51 remaining cards are in hands (plus the 1 on the table = 52).
  assert.equal(
    room.players.reduce((sum, p) => sum + p.hand.length, 0) + game.trick.cards.length,
    52,
  );
  assert.equal(game.trick.cards.length, 1);
  assert.equal(game.trick.cards[0].playerId, result.starterId);
  assert.equal(game.trick.cards[0].card.id, 'S-A-0');
  assert.equal(game.trick.cards[0].card.suit, 'S');
  assert.equal(game.trick.cards[0].card.rank, 'A');
  assert.equal(game.trick.leadSuit, 'S');
  // The holder of the Ace has already played it and the next seat is up.
  const seated = room.players.slice().sort((a, b) => a.seat - b.seat);
  const starterIndex = seated.findIndex((p) => p.id === result.starterId);
  const next = seated[(starterIndex + 1) % seated.length];
  assert.equal(game.turnPlayerId, next.id);
  assert.ok(!game.playerById(result.starterId).hand.some((c) => c.id === 'S-A-0'));

  const started = game.drainEvents().find((e) => e.type === 'gameStarted');
  assert.equal(started.starterId, result.starterId);
  assert.equal(started.openingCardId, 'S-A-0');

  const state = game.getStateFor('p0');
  const serialized = JSON.stringify(state);
  assert.equal(state.you.hand.length, room.players[0].hand.length);
  assert.equal(state.trick.cards[0].card.id, 'S-A-0');
  assert.ok(!serialized.includes('secret-token'));
  assert.ok(!serialized.includes('"token"'));

  const otherCardIds = room.players[1].hand.map((c) => c.id);
  for (const id of otherCardIds) {
    assert.equal(serialized.includes(id), false, `leaked ${id}`);
  }
});

test('host deck override is honoured', () => {
  const room = makeRoom(3, { deckMode: '2' });
  const game = new GameEngine(room);
  assert.equal(game.start().ok, true);
  assert.equal(game.deckCount, 2);
  assert.equal(
    room.players.reduce((sum, p) => sum + p.hand.length, 0) + game.trick.cards.length,
    104,
  );
  assert.equal(game.trick.cards[0].card.id, 'S-A-0');
});

test('rejects out-of-turn, stale, and cards not in hand', () => {
  const room = makeRoom(3);
  const game = new GameEngine(room);
  setupTrick(game, {
    hands: {
      p0: [card('S', '2'), card('H', '4')],
      p1: [card('S', 'K'), card('H', '2')],
      p2: [card('S', '3'), card('D', '4')],
    },
  });

  assert.equal(game.playCard('p1', 'S-K', game.turnSeq).code, 'OUT_OF_TURN');
  assert.equal(game.playCard('p0', 'S-2', game.turnSeq + 1).code, 'STALE_TURN');
  assert.equal(game.playCard('p0', 'H-9', game.turnSeq).code, 'NOT_IN_HAND');
  assert.equal(game.playCard('p0', 'S-2', String(game.turnSeq)).code, 'STALE_TURN');
});

test('enforces follow-suit and resolves tochoo pickup + picker leads', () => {
  const room = makeRoom(3);
  const game = new GameEngine(room);
  setupTrick(game, {
    hands: {
      p0: [card('S', '2')],
      p1: [card('S', 'K'), card('H', '2')],
      p2: [card('H', '3'), card('D', '4')],
    },
  });

  assert.equal(game.playCard('p0', 'S-2', game.turnSeq).ok, true);
  assert.equal(game.turnPlayerId, 'p1');
  assert.equal(game.playCard('p1', 'H-2', game.turnSeq).code, 'MUST_FOLLOW_SUIT');
  assert.equal(game.playCard('p1', 'S-K', game.turnSeq).ok, true);
  assert.equal(game.playCard('p2', 'H-3', game.turnSeq).ok, true);

  // The cutting card stays on show with the rest of the trick for a beat.
  assert.equal(game.resolving.kind, 'tochoo');
  assert.equal(game.resolving.throwerId, 'p2');
  assert.equal(game.resolving.pickerId, 'p1');
  assert.equal(game.trick.cards.length, 3);
  assert.equal(game.trick.cards[2].card.id, 'H-3');
  assert.equal(game.playerById('p1').hand.length, 1, 'picker has not picked up yet');
  assert.equal(game.turnPlayerId, null);
  assert.equal(game.playCard('p1', 'H-2', game.turnSeq).code, 'RESOLVING');
  assert.equal(game.askLastCard('p1').code, 'RESOLVING');
  assert.equal(game.autoPlayCard('p1'), null);
  for (const viewer of ['p0', 'p1', 'p2']) {
    const view = game.getStateFor(viewer);
    assert.equal(view.trick.cards.length, 3, `${viewer} sees all three cards`);
    assert.equal(view.trick.cards[2].playerId, 'p2');
    assert.equal(view.resolving.kind, 'tochoo');
  }

  settle(game);

  // p1 played S-K (highest spade) and picks up all three table cards.
  assert.equal(game.resolving, null);
  assert.equal(game.playerById('p1').hand.length, 4);
  assert.equal(game.discardCount, 0);
  assert.equal(game.trickNumber, 2);
  assert.equal(game.turnPlayerId, 'p1');
  assert.equal(game.phase, 'playing');
  assert.ok(game.drainEvents().some((e) => e.type === 'tochoo'));
  assert.equal(game.finishResolve().code, 'NO_RESOLVE');
});

test('three players: the last card of a trick is shown to everyone before the trick is discarded', () => {
  const room = makeRoom(3);
  const game = new GameEngine(room);
  setupTrick(game, {
    hands: {
      p0: [card('S', '2'), card('H', '4')],
      p1: [card('S', 'K'), card('H', '2')],
      p2: [card('S', '3'), card('D', '4')],
    },
  });

  assert.equal(game.playCard('p0', 'S-2', game.turnSeq).ok, true);
  assert.equal(game.playCard('p1', 'S-K', game.turnSeq).ok, true);
  const before = Date.now();
  assert.equal(game.playCard('p2', 'S-3', game.turnSeq).ok, true);

  // c's final card is on the table and every player's state contains all 3 cards.
  for (const viewer of ['p0', 'p1', 'p2']) {
    const view = game.getStateFor(viewer);
    assert.equal(view.trick.cards.length, 3);
    assert.deepEqual(view.trick.cards.map((c) => c.card.id), ['S-2', 'S-K', 'S-3']);
    assert.equal(view.trick.cards[2].playerId, 'p2');
    assert.equal(view.discardCount, 0);
    assert.ok(view.resolving, 'clients see the settle window');
    assert.equal(view.resolving.kind, 'normal');
    assert.equal(view.resolving.winnerId, 'p1');
    assert.ok(view.resolving.resolveAt >= before + 500, 'the reveal beat is long enough to see');
    assert.equal(view.turnPlayerId, null);
  }
  // Nothing can be played or asked while the trick sits on the table.
  assert.equal(game.playCard('p0', 'H-4', game.turnSeq).code, 'RESOLVING');
  assert.equal(game.askLastCard('p1').code, 'RESOLVING');
  assert.equal(game.autoPlayCard('p0'), null);

  settle(game);
  const after = game.getStateFor('p0');
  assert.equal(after.trickNumber, 2);
  assert.equal(after.discardCount, 3);
  assert.equal(after.trick.cards.length, 0);
  assert.equal(after.resolving, null);
  assert.equal(after.turnPlayerId, 'p1');
  assert.equal(after.players.find((p) => p.id === 'p2').cardCount, 1);
});

test('a player leaving during the settle window does not break resolution', () => {
  const room = makeRoom(4);
  const game = new GameEngine(room);
  setupTrick(game, {
    hands: {
      p0: [card('S', '2'), card('H', '4')],
      p1: [card('S', 'K'), card('D', '2'), card('D', '3')],
      p2: [card('H', '3'), card('D', '4')],
      p3: [card('D', '9'), card('D', '8')],
    },
  });
  game.playCard('p0', 'S-2', game.turnSeq);
  game.playCard('p1', 'S-K', game.turnSeq);
  game.playCard('p2', 'H-3', game.turnSeq);
  // p2 cut, so p1 is the picker; p1 leaves during the pause.
  assert.equal(game.resolving.kind, 'tochoo');
  assert.equal(game.resolving.pickerId, 'p1');
  game.removePlayer('p1');
  assert.equal(game.resolving.pickerId, 'p0', 'the pickup follows the new danger card');
  settle(game);
  assert.equal(game.phase, 'playing');
  assert.equal(game.playerById('p1').left, true);
  assert.equal(game.playerById('p0').hand.length, 4);
});

test('multi-deck tie: first played highest leading-suit card is the picker', () => {
  const room = makeRoom(3);
  const game = new GameEngine(room);
  setupTrick(game, {
    hands: {
      p0: [card('S', 'K', 0)],
      p1: [card('S', 'K', 1)],
      p2: [card('H', '2'), card('D', '3')],
    },
  });

  assert.equal(game.playCard('p0', 'S-K', game.turnSeq).ok, true);
  assert.equal(game.playCard('p1', 'S-K-1', game.turnSeq).ok, true);
  assert.equal(game.playCard('p2', 'H-2', game.turnSeq).ok, true);
  assert.equal(game.resolving.kind, 'tochoo');
  assert.equal(game.resolving.pickerId, 'p0');
  settle(game);

  assert.equal(game.playerById('p0').hand.length, 3);
  assert.equal(game.playerById('p1').safe, true);
  assert.equal(game.turnPlayerId, 'p0');
});

test('first-trick safety discards off-suit cards without a pickup', () => {
  const room = makeRoom(3, { firstRoundSafe: true });
  const game = new GameEngine(room);
  setupTrick(game, {
    isFirst: true,
    hands: {
      p0: [card('S', 'A'), card('D', '2')],
      p1: [card('S', 'K'), card('D', '3')],
      p2: [card('H', '5'), card('D', '4')],
    },
  });

  assert.equal(game.playCard('p0', 'S-A', game.turnSeq).ok, true);
  assert.equal(game.playCard('p1', 'S-K', game.turnSeq).ok, true);
  assert.equal(game.playCard('p2', 'H-5', game.turnSeq).ok, true);
  assert.equal(game.resolving.kind, 'normal');
  settle(game);

  assert.equal(game.playerById('p2').hand.length, 1, 'off-suit card was discarded');
  assert.equal(game.discardCount, 3);
  assert.equal(game.trickNumber, 2);
  assert.equal(game.turnPlayerId, 'p0');
});

test('first-trick penalty applies when the host disables safety', () => {
  const room = makeRoom(3, { firstRoundSafe: false });
  const game = new GameEngine(room);
  setupTrick(game, {
    isFirst: true,
    hands: {
      p0: [card('S', 'A'), card('D', '2')],
      p1: [card('S', 'K'), card('D', '3')],
      p2: [card('H', '5'), card('D', '4')],
    },
  });

  assert.equal(game.playCard('p0', 'S-A', game.turnSeq).ok, true);
  assert.equal(game.playCard('p1', 'S-K', game.turnSeq).ok, true);
  assert.equal(game.playCard('p2', 'H-5', game.turnSeq).ok, true);
  assert.equal(game.resolving.kind, 'tochoo');
  settle(game);

  assert.equal(game.playerById('p0').hand.length, 4);
  assert.equal(game.turnPlayerId, 'p0');
  assert.equal(game.discardCount, 0);
});

test('tochooLead=thrower lets the cutter lead the next trick', () => {
  const room = makeRoom(3, { tochooLead: 'thrower' });
  const game = new GameEngine(room);
  setupTrick(game, {
    hands: {
      p0: [card('S', '2')],
      p1: [card('S', 'K'), card('H', '2')],
      p2: [card('H', '3'), card('D', '4')],
    },
  });

  game.playCard('p0', 'S-2', game.turnSeq);
  game.playCard('p1', 'S-K', game.turnSeq);
  game.playCard('p2', 'H-3', game.turnSeq);
  settle(game);
  assert.equal(game.turnPlayerId, 'p2');
});

test('a player who empties their hand becomes safe and is skipped', () => {
  const room = makeRoom(3);
  const game = new GameEngine(room);
  setupTrick(game, {
    hands: {
      p0: [card('S', 'A')],
      p1: [card('S', 'K'), card('D', '2')],
      p2: [card('S', 'Q'), card('D', '3')],
    },
  });

  game.playCard('p0', 'S-A', game.turnSeq);
  game.playCard('p1', 'S-K', game.turnSeq);
  game.playCard('p2', 'S-Q', game.turnSeq);
  settle(game);

  assert.equal(game.playerById('p0').safe, true);
  assert.equal(game.phase, 'playing');
  assert.equal(game.trickNumber, 2);
  // p0 won but is safe, so p1 leads next.
  assert.equal(game.turnPlayerId, 'p1');
  assert.deepEqual(game.trick.expected, ['p1', 'p2']);
});

test('game ends when one player remains with cards and crowns the donkey', () => {
  const room = makeRoom(2);
  const game = new GameEngine(room);
  setupTrick(game, {
    hands: {
      p0: [card('S', 'A')],
      p1: [card('S', 'K'), card('H', '2')],
    },
  });

  game.playCard('p0', 'S-A', game.turnSeq);
  game.playCard('p1', 'S-K', game.turnSeq);
  assert.equal(game.phase, 'playing', 'the game does not end until the held trick settles');
  assert.equal(game.resolving.kind, 'normal');
  settle(game);

  assert.equal(game.playerById('p0').safe, true);
  assert.equal(game.phase, 'ended');
  assert.equal(game.donkeyId, 'p1');
  assert.ok(game.drainEvents().some((e) => e.type === 'gameOver'));
});

test('auto-play always picks a legal card and follows suit when able', () => {
  const room = makeRoom(3);
  const game = new GameEngine(room);
  setupTrick(game, {
    hands: {
      p0: [card('S', '2'), card('H', '4')],
      p1: [card('S', 'K'), card('H', '2'), card('H', '9')],
      p2: [card('S', '3'), card('D', '4')],
    },
  });

  // out of turn -> nothing happens
  assert.equal(game.autoPlayCard('p1'), null);
  assert.equal(game.turnPlayerId, 'p0');

  assert.equal(game.playCard('p0', 'S-2', game.turnSeq).ok, true);
  const played = game.autoPlayCard('p1');
  assert.ok(played, 'p1 should auto-play');
  assert.equal(played.suit, 'S', 'p1 held spades, so the auto-play must follow suit');
  assert.equal(game.turnPlayerId, 'p2');
  assert.equal(game.playerById('p1').hand.length, 2);

  // a safe player or a finished game cannot auto-play
  game.phase = 'ended';
  assert.equal(game.autoPlayCard('p2'), null);
});

test('removing a player mid-trick advances to the next seat', () => {
  const room = makeRoom(3);
  const game = new GameEngine(room);
  setupTrick(game, {
    hands: {
      p0: [card('S', '2')],
      p1: [card('S', 'K'), card('H', '2')],
      p2: [card('H', '3'), card('D', '4')],
    },
  });

  game.playCard('p0', 'S-2', game.turnSeq);
  assert.equal(game.turnPlayerId, 'p1');
  game.removePlayer('p1');
  assert.equal(game.turnPlayerId, 'p2');
  assert.deepEqual(game.trick.expected, ['p0', 'p2']);
});

// ------------------------------------------------------- placements (1st, 2nd...)

test('placements follow finishing order and leave the Katthe unplaced', () => {
  const room = makeRoom(4);
  const game = new GameEngine(room);
  setupTrick(game, {
    hands: {
      p0: [card('S', 'A')],
      p1: [card('S', 'K'), card('H', 'A')],
      p2: [card('S', 'Q')],
      p3: [card('S', 'J'), card('D', '4'), card('H', '2', 1)],
    },
  });
  game.drainEvents();

  // Trick 1: p0 and p2 both empty their hands, in play order p0 then p2.
  assert.equal(game.playCard('p0', 'S-A', game.turnSeq).ok, true);
  assert.equal(game.playCard('p1', 'S-K', game.turnSeq).ok, true);
  assert.equal(game.playCard('p2', 'S-Q', game.turnSeq).ok, true);
  assert.equal(game.playCard('p3', 'S-J', game.turnSeq).ok, true);
  settle(game);

  assert.deepEqual(game.placements, ['p0', 'p2']);
  assert.equal(game.playerById('p0').place, 1);
  assert.equal(game.playerById('p2').place, 2);
  assert.equal(game.playerById('p1').place, null);
  assert.equal(game.playerById('p3').place, null);
  // p0 won the trick but is safe, so p1 leads trick 2.
  assert.equal(game.trickNumber, 2);
  assert.equal(game.turnPlayerId, 'p1');

  const safeEvents = game.drainEvents().filter((e) => e.type === 'playerSafe');
  assert.deepEqual(
    safeEvents.map((e) => [e.playerId, e.place]),
    [['p0', 1], ['p2', 2]],
  );

  // Trick 2: p1 empties their hand, p3 is left holding cards -> 3rd place, KATTHE.
  assert.equal(game.playCard('p1', 'H-A', game.turnSeq).ok, true);
  assert.equal(game.playCard('p3', 'H-2-1', game.turnSeq).ok, true);
  settle(game);
  assert.deepEqual(game.placements, ['p0', 'p2', 'p1']);
  assert.equal(game.playerById('p1').place, 3);
  assert.equal(game.phase, 'ended');
  assert.equal(game.donkeyId, 'p3');
  assert.equal(game.playerById('p3').place, null);
  assert.equal(game.playerById('p3').safe, false);

  const over = game.drainEvents().find((e) => e.type === 'gameOver');
  assert.equal(over.donkeyId, 'p3');
  assert.equal(over.cardCount, 1);

  const forP2 = game.getStateFor('p2');
  assert.deepEqual(forP2.placements, ['p0', 'p2', 'p1']);
  assert.equal(forP2.you.place, 2);
  assert.deepEqual(
    forP2.players.map((p) => [p.id, p.place, p.safe]),
    [['p0', 1, true], ['p1', 3, true], ['p2', 2, true], ['p3', null, false]],
  );
});

test('a player who leaves during a game gets no placement and is not crowned', () => {
  const room = makeRoom(3);
  const game = new GameEngine(room);
  setupTrick(game, {
    hands: {
      p0: [card('S', 'A')],
      p1: [card('S', 'K'), card('D', '2')],
      p2: [card('S', 'Q'), card('D', '3')],
    },
  });
  game.playCard('p0', 'S-A', game.turnSeq);
  game.playCard('p1', 'S-K', game.turnSeq);
  game.playCard('p2', 'S-Q', game.turnSeq);
  settle(game);
  assert.equal(game.playerById('p0').safe, true);
  assert.equal(game.playerById('p0').place, 1);
  game.removePlayer('p2'); // walks out mid-game during trick 2
  assert.equal(game.playerById('p2').place, null);
  assert.deepEqual(game.placements, ['p0']);
  assert.equal(game.phase, 'ended');
  // p2 is not active anymore; the remaining player holding cards is the Katthe.
  assert.equal(game.donkeyId, 'p1');
  assert.ok(!game.placements.includes('p2'));
});

// ------------------------------------------------------- ask for the last card

test('ask is only allowed for the turn player when the next active player has exactly one card', () => {
  const room = makeRoom(3);
  const game = new GameEngine(room);
  setupTrick(game, {
    hands: {
      p0: [card('S', 'A'), card('H', '4')],
      p1: [card('D', '5'), card('D', '6')],
      p2: [card('S', 'K'), card('H', '9')],
    },
  });

  // Next player (p1) holds two cards -> no ask available.
  assert.equal(game.askTargetFor('p0'), null);
  assert.equal(game.getStateFor('p0').you.askTargetId, null);
  const denied = game.askLastCard('p0');
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'ASK_NOT_ALLOWED');

  // p1 now holds exactly one card.
  game.playerById('p1').hand = [card('D', '5')];
  assert.equal(game.askTargetFor('p0').id, 'p1');
  assert.equal(game.getStateFor('p0').you.askTargetId, 'p1');
  assert.equal(game.getStateFor('p1').you.askTargetId, null);

  // Only the player whose turn it is can ask.
  assert.equal(game.askLastCard('p1').code, 'OUT_OF_TURN');
  assert.equal(game.askLastCard('p2').code, 'OUT_OF_TURN');

  // Safe players are skipped when looking for "the next player".
  setupTrick(game, {
    hands: {
      p0: [card('S', 'A'), card('H', '4')],
      p1: [],
      p2: [card('D', '5')],
    },
  });
  game.playerById('p1').safe = true;
  game.trick.expected = ['p0', 'p2'];
  assert.equal(game.askTargetFor('p0').id, 'p2');
});

test('giving the last card makes the target instantly safe with the next placement and the asker keeps the turn', () => {
  const room = makeRoom(4);
  const game = new GameEngine(room);
  setupTrick(game, {
    hands: {
      p0: [card('S', 'A'), card('H', '4')],
      p1: [card('D', '5')],
      p2: [card('S', 'K'), card('H', '9')],
      p3: [],
    },
  });
  // p3 already finished earlier in 1st place, so the giver should get 2nd.
  game.playerById('p3').safe = true;
  game.playerById('p3').place = 1;
  game.placements = ['p3'];
  game.trick.expected = ['p0', 'p1', 'p2'];
  game.drainEvents();

  const seq = game.turnSeq;
  const asked = game.askLastCard('p0');
  assert.equal(asked.ok, true);
  assert.equal(asked.targetId, 'p1');
  assert.equal(typeof asked.deadline, 'number');
  assert.equal(game.pendingAsk.targetId, 'p1');
  assert.equal(game.pendingAsk.askerId, 'p0');
  assert.equal(game.turnSeq, seq);

  // While the request is open nobody can play and nobody can ask again.
  assert.equal(game.playCard('p0', 'S-A', seq).code, 'ASK_PENDING');
  assert.equal(game.autoPlayCard('p0'), null);
  assert.equal(game.askLastCard('p0').code, 'ASK_PENDING');
  // Only the target may answer.
  assert.equal(game.respondAsk('p0', true).code, 'NOT_TARGET');
  assert.equal(game.respondAsk('p2', true).code, 'NOT_TARGET');

  const pendingState = game.getStateFor('p2');
  assert.deepEqual(pendingState.pendingAsk, {
    askerId: 'p0',
    targetId: 'p1',
    deadline: asked.deadline,
  });

  const answered = game.respondAsk('p1', true);
  assert.equal(answered.ok, true);
  assert.equal(answered.gave, true);
  assert.equal(game.pendingAsk, null);
  assert.equal(game.askDeadline, null);

  // Target is safe in the next placement, card moved to the asker, turn stays.
  assert.equal(game.playerById('p1').safe, true);
  assert.equal(game.playerById('p1').place, 2);
  assert.equal(game.playerById('p1').hand.length, 0);
  assert.deepEqual(game.placements, ['p3', 'p1']);
  assert.ok(game.playerById('p0').hand.some((c) => c.id === 'D-5'));
  assert.equal(game.playerById('p0').hand.length, 3);
  assert.equal(game.turnPlayerId, 'p0');
  assert.equal(game.turnSeq, seq);
  assert.deepEqual(game.trick.expected, ['p0', 'p2']);

  const events = game.drainEvents();
  assert.deepEqual(events.map((e) => e.type), ['lastCardAsked', 'lastCardResponse', 'lastCardGiven', 'playerSafe']);
  assert.equal(events[1].gave, true);
  assert.equal(events[1].timedOut, false);
  assert.equal(events[2].card.id, 'D-5');
  assert.equal(events[3].playerId, 'p1');
  assert.equal(events[3].place, 2);
  assert.equal(events[3].reason, 'gaveLastCard');

  // Asking is once per turn, even though the turn continues.
  assert.equal(game.askLastCard('p0').code, 'ASK_USED');

  // p0 plays on; play skips the now-safe giver and moves straight to p2.
  assert.equal(game.playCard('p0', 'S-A', seq).ok, true);
  assert.equal(game.turnPlayerId, 'p2');
});

test('declining or timing out keeps the last card, the turn and the "once per turn" limit', () => {
  const room = makeRoom(3, { turnTimer: 30 });
  const game = new GameEngine(room);
  setupTrick(game, {
    hands: {
      p0: [card('S', 'A'), card('H', '4')],
      p1: [card('D', '5')],
      p2: [card('S', 'K'), card('H', '9'), card('D', '2')],
    },
  });

  const seq = game.turnSeq;
  const asked = game.askLastCard('p0');
  assert.equal(asked.ok, true);
  assert.equal(game.turnDeadline, null, 'turn timer pauses while the request is open');
  game.drainEvents();

  const declined = game.respondAsk('p1', false);
  assert.equal(declined.ok, true);
  assert.equal(declined.gave, false);
  assert.equal(game.pendingAsk, null);
  assert.equal(game.playerById('p1').safe, false);
  assert.equal(game.playerById('p1').place, null);
  assert.deepEqual(game.placements, []);
  assert.equal(game.playerById('p1').hand[0].id, 'D-5');
  assert.equal(game.playerById('p0').hand.length, 2);
  assert.equal(game.turnPlayerId, 'p0');
  assert.equal(game.turnSeq, seq);
  assert.ok(game.turnDeadline > Date.now() + 20000, 'turn timer restarts after the answer');
  const declinedEvents = game.drainEvents();
  assert.deepEqual(declinedEvents.map((e) => e.type), ['lastCardResponse']);
  assert.equal(declinedEvents[0].gave, false);
  assert.equal(declinedEvents[0].timedOut, false);

  assert.equal(game.askLastCard('p0').code, 'ASK_USED');

  // New turn for p0 (rigged): a timeout counts as "kept it", never as giving.
  setupTrick(game, {
    turnSeq: 21,
    hands: {
      p0: [card('S', 'A'), card('H', '4')],
      p1: [card('D', '5')],
      p2: [card('S', 'K'), card('H', '9'), card('D', '2')],
    },
  });
  game.askUsedSeq = null;
  game.drainEvents();
  assert.equal(game.askLastCard('p0').ok, true);
  const timedOut = game.respondAsk('p1', true, { timedOut: true });
  assert.equal(timedOut.ok, true);
  assert.equal(timedOut.gave, false, 'a timeout never hands over the card');
  assert.equal(game.pendingAsk, null);
  assert.equal(game.playerById('p1').safe, false);
  assert.equal(game.playerById('p0').hand.length, 2);
  assert.equal(game.turnPlayerId, 'p0');
  const timeoutEvents = game.drainEvents();
  assert.deepEqual(timeoutEvents.map((e) => e.type), ['lastCardAsked', 'lastCardResponse']);
  assert.equal(timeoutEvents[1].gave, false);
  assert.equal(timeoutEvents[1].timedOut, true);
});

test('a pending last-card request is cancelled when either participant leaves', () => {
  const hands = () => ({
    p0: [card('S', 'A'), card('H', '4')],
    p1: [card('D', '5')],
    p2: [card('S', 'K'), card('H', '9')],
  });

  // Target leaves.
  let room = makeRoom(3);
  let game = new GameEngine(room);
  setupTrick(game, { hands: hands() });
  assert.equal(game.askLastCard('p0').ok, true);
  game.drainEvents();
  game.removePlayer('p1');
  assert.equal(game.pendingAsk, null);
  assert.equal(game.askDeadline, null);
  let events = game.drainEvents();
  const cancelTarget = events.find((e) => e.type === 'lastCardCancelled');
  assert.ok(cancelTarget);
  assert.equal(cancelTarget.reason, 'targetLeft');
  assert.equal(game.playerById('p1').place, null);
  assert.ok(!game.placements.includes('p1'));
  assert.equal(game.playerById('p1').safe, true, 'a player who leaves is out of the rotation');
  assert.equal(game.turnPlayerId, 'p0');
  assert.deepEqual(game.trick.expected, ['p0', 'p2']);
  assert.equal(game.respondAsk('p1', true).code, 'NO_ASK');
  // The turn carries on normally for the asker.
  assert.equal(game.playCard('p0', 'S-A', game.turnSeq).ok, true);
  assert.equal(game.turnPlayerId, 'p2');

  // Asker leaves.
  room = makeRoom(3);
  game = new GameEngine(room);
  setupTrick(game, { hands: hands() });
  assert.equal(game.askLastCard('p0').ok, true);
  game.drainEvents();
  game.removePlayer('p0');
  assert.equal(game.pendingAsk, null);
  assert.equal(game.askDeadline, null);
  events = game.drainEvents();
  const cancelAsker = events.find((e) => e.type === 'lastCardCancelled');
  assert.ok(cancelAsker);
  assert.equal(cancelAsker.reason, 'askerLeft');
  assert.equal(game.turnPlayerId, 'p1');
  assert.equal(game.phase, 'playing');
});

test('giving the last card as the final opponent ends the game instantly', () => {
  const room = makeRoom(2);
  const game = new GameEngine(room);
  setupTrick(game, {
    hands: {
      p0: [card('S', 'A'), card('H', '4')],
      p1: [card('D', '5')],
    },
  });
  game.drainEvents();

  assert.equal(game.askLastCard('p0').ok, true);
  const result = game.respondAsk('p1', true);
  assert.equal(result.ok, true);
  assert.equal(game.phase, 'ended');
  assert.equal(game.donkeyId, 'p0');
  assert.equal(game.playerById('p1').safe, true);
  assert.equal(game.playerById('p1').place, 1);
  assert.deepEqual(game.placements, ['p1']);
  assert.equal(game.playerById('p0').hand.length, 3);
  assert.equal(game.pendingAsk, null);

  const events = game.drainEvents();
  const safe = events.find((e) => e.type === 'playerSafe');
  assert.equal(safe.playerId, 'p1');
  assert.equal(safe.place, 1);
  assert.equal(safe.reason, 'gaveLastCard');
  const over = events.find((e) => e.type === 'gameOver');
  assert.ok(over);
  assert.equal(over.donkeyId, 'p0');
  assert.equal(over.cardCount, 3);
  assert.equal(events[events.length - 1].type, 'gameOver');
});
