'use strict';

const crypto = require('crypto');
const { RANK_VALUE, SUIT_META, MAX_DECKS } = require('./constants');
const { buildDeck, shuffle, sortHand, decksForPlayerCount } = require('./deck');

const publicCard = (card) => ({ id: card.id, suit: card.suit, rank: card.rank });

/**
 * Server-authoritative Katthe / Bhabhi engine.
 *
 * A GameEngine instance is owned by a room. It never trusts a client for
 * anything except "I want to play this card id, on this turn sequence".
 */
class GameEngine {
  constructor(room) {
    this.room = room;
    this.phase = 'lobby'; // lobby | playing | ended
    this.deckCount = 0;
    this.trickNumber = 0;
    this.trick = null;
    this.turnPlayerId = null;
    this.turnSeq = 0;
    this.turnDeadline = null;
    this.discardCount = 0;
    this.donkeyId = null;
    this.startedAt = null;
    this.endedAt = null;
    this.placements = []; // player ids in the order they went safe (1st, 2nd, ...)
    this.pendingAsk = null; // { askerId, targetId, deadline } for the last-card request
    this.askDeadline = null;
    this.askUsedSeq = null; // turnSeq at which the current player already asked
    // Set while a completed trick's final card is still on show to everyone.
    // { kind: 'normal'|'tochoo', trickNumber, winnerId, throwerId, pickerId, resolveAt }
    this.resolving = null;
    this.log = [];
    this._events = [];
  }

  static get ASK_TIMEOUT_MS() {
    return 15000;
  }

  /**
   * How long the last card of a trick stays on the table before the trick is
   * discarded / picked up. Overridable through the environment so tests can
   * shrink the beat.
   */
  static _envMs(name, fallback) {
    const raw = Number(process.env[name]);
    return Number.isFinite(raw) && raw >= 0 ? raw : fallback;
  }

  static get TRICK_REVEAL_MS() {
    return GameEngine._envMs('KATTHE_TRICK_REVEAL_MS', 1300);
  }

  static get TOCHOO_REVEAL_MS() {
    return GameEngine._envMs('KATTHE_TOCHOO_REVEAL_MS', 1600);
  }

  get settings() {
    return this.room.settings;
  }

  get players() {
    return this.room.players;
  }

  activePlayers() {
    return this.players.filter((p) => !p.safe && !p.left);
  }

  playerById(id) {
    return this.players.find((p) => p.id === id) || null;
  }

  _event(event) {
    const full = { ...event, ts: Date.now() };
    this._events.push(full);
    this.log.push(full);
    if (this.log.length > 40) this.log.splice(0, this.log.length - 40);
    return full;
  }

  drainEvents() {
    const events = this._events;
    this._events = [];
    return events;
  }

  noteEvent(event) {
    return this._event(event);
  }

  // ---------------------------------------------------------------- lifecycle

  start() {
    const seated = this.players
      .filter((p) => !p.left)
      .sort((a, b) => a.seat - b.seat);

    if (seated.length < 2) {
      return { ok: false, error: 'At least 2 players are required.' };
    }

    this.phase = 'playing';
    this.trickNumber = 0;
    this.discardCount = 0;
    this.donkeyId = null;
    this.startedAt = Date.now();
    this.endedAt = null;
    this.placements = [];
    this.pendingAsk = null;
    this.askDeadline = null;
    this.askUsedSeq = null;
    this.resolving = null;
    this.log = [];
    this._events = [];

    for (const p of this.players) {
      p.hand = [];
      p.safe = false;
      p.place = null;
    }

    const configured =
      this.settings.deckMode === 'auto'
        ? decksForPlayerCount(seated.length)
        : Math.max(1, Math.min(MAX_DECKS, parseInt(this.settings.deckMode, 10) || 1));
    this.deckCount = configured;

    const deck = shuffle(buildDeck(configured));

    // Classic deal: one card at a time, round-robin. Extra cards go to the
    // first seats. Every card in the deck is dealt.
    for (let i = 0; i < deck.length; i += 1) {
      seated[i % seated.length].hand.push(deck[i]);
    }
    for (const p of seated) sortHand(p.hand);

    // The canonical Ace of Spades (first deck) opens every game. The holder
    // leads it automatically, so the first card on the table is always the
    // Ace of Spades — never any other card. With multiple decks the other
    // Aces of Spades are ordinary cards; deck 0's Ace is the starter.
    const starter =
      seated.find((p) => p.hand.some((c) => c.id === 'S-A-0')) ||
      seated.find((p) => p.hand.some((c) => c.suit === 'S' && c.rank === 'A')) ||
      seated[0];
    const openingCard =
      starter.hand.find((c) => c.id === 'S-A-0') ||
      starter.hand.find((c) => c.suit === 'S' && c.rank === 'A') ||
      null;

    this.turnSeq = 0;
    this._event({
      type: 'gameStarted',
      starterId: starter.id,
      openingCardId: openingCard ? openingCard.id : null,
      deckCount: this.deckCount,
      playerCount: seated.length,
    });
    this.startTrick(starter.id, true);

    // Commit the opening Ace of Spades for the starter. If it is somehow
    // missing (should never happen when every card is dealt), the starter
    // simply leads normally.
    let openingCardId = null;
    if (openingCard) {
      const opened = this.playCard(starter.id, openingCard.id, this.turnSeq);
      if (opened.ok) openingCardId = openingCard.id;
    }

    return { ok: true, starterId: starter.id, openingCardId, deckCount: this.deckCount };
  }

  startTrick(leaderId, isFirst) {
    this.trickNumber += 1;
    this.resolving = null;

    let leader = leaderId;
    const lp = this.playerById(leader);
    if (!lp || lp.safe || lp.left) leader = this.nextActiveAfter(leader);

    const active = this.activePlayers().sort((a, b) => a.seat - b.seat);
    if (!active.length) {
      this.endGame(null);
      return;
    }
    if (!leader) leader = active[0].id;

    // Rotate the active seat order so the leader is first.
    const leaderIndex = active.findIndex((p) => p.id === leader);
    const rotated =
      leaderIndex === -1
        ? active
        : [...active.slice(leaderIndex), ...active.slice(0, leaderIndex)];

    this.trick = {
      leaderId: leader,
      leadSuit: null,
      cards: [],
      expected: rotated.map((p) => p.id),
      dangerPlayerId: null,
      dangerRankValue: 0,
      isFirstTrick: Boolean(isFirst),
    };

    this.turnPlayerId = leader;
    this.turnSeq += 1;
    this.turnDeadline = this.settings.turnTimer > 0
      ? Date.now() + this.settings.turnTimer * 1000
      : null;

    this._event({
      type: 'turnStarted',
      playerId: leader,
      turnSeq: this.turnSeq,
      deadline: this.turnDeadline,
      trickNumber: this.trickNumber,
    });
  }

  // ------------------------------------------------------------------- moves

  playCard(playerId, cardId, turnSeq) {
    if (this.phase !== 'playing') {
      return { ok: false, error: 'The game is not running.', code: 'NOT_PLAYING' };
    }
    if (this.resolving) {
      return {
        ok: false,
        error: 'The trick is being settled \u2014 wait a moment.',
        code: 'RESOLVING',
      };
    }
    if (this.pendingAsk) {
      return {
        ok: false,
        error: 'Wait for the last-card request to be answered.',
        code: 'ASK_PENDING',
      };
    }
    if (typeof playerId !== 'string' || typeof cardId !== 'string') {
      return { ok: false, error: 'Malformed move payload.', code: 'BAD_PAYLOAD' };
    }
    if (cardId.length > 32) {
      return { ok: false, error: 'Malformed card id.', code: 'BAD_PAYLOAD' };
    }

    const player = this.playerById(playerId);
    if (!player || player.left) {
      return { ok: false, error: 'Player not found in this room.', code: 'NO_PLAYER' };
    }
    if (player.safe) {
      return { ok: false, error: 'You are already safe.', code: 'SAFE' };
    }
    if (this.turnPlayerId !== playerId) {
      return { ok: false, error: 'It is not your turn.', code: 'OUT_OF_TURN' };
    }
    if (!Number.isInteger(turnSeq) || turnSeq !== this.turnSeq) {
      return {
        ok: false,
        error: 'That move is stale. Wait for the latest table state.',
        code: 'STALE_TURN',
      };
    }
    if (this.trick.cards.some((c) => c.playerId === playerId)) {
      return { ok: false, error: 'You already played this trick.', code: 'DUPLICATE_MOVE' };
    }

    const cardIndex = player.hand.findIndex((c) => c.id === cardId);
    if (cardIndex === -1) {
      return { ok: false, error: 'That card is not in your hand.', code: 'NOT_IN_HAND' };
    }

    const card = player.hand[cardIndex];
    const leadSuit = this.trick.leadSuit;

    // Follow-suit rule: if you hold the led suit you must play it.
    if (
      leadSuit &&
      card.suit !== leadSuit &&
      player.hand.some((c) => c.suit === leadSuit)
    ) {
      return {
        ok: false,
        error: `You must follow ${SUIT_META[leadSuit].name}.`,
        code: 'MUST_FOLLOW_SUIT',
      };
    }

    // ---- Commit the move ----
    player.hand.splice(cardIndex, 1);

    const order = this.trick.cards.length;
    if (order === 0) this.trick.leadSuit = card.suit;

    this.trick.cards.push({
      playerId,
      card,
      order,
    });

    if (card.suit === this.trick.leadSuit) {
      const value = RANK_VALUE[card.rank];
      // Strictly greater => on a multi-deck tie the first-played card stays
      // the danger/winning card.
      if (value > this.trick.dangerRankValue) {
        this.trick.dangerRankValue = value;
        this.trick.dangerPlayerId = playerId;
      }
    }

    this._event({
      type: 'cardPlayed',
      playerId,
      card: publicCard(card),
      turnSeq: this.turnSeq,
    });

    const followedSuit = card.suit === this.trick.leadSuit;
    const isOffSuit = order > 0 && !followedSuit;

    if (isOffSuit) {
      if (this.trick.isFirstTrick && this.settings.firstRoundSafe) {
        // First-trick safety: a void player discards safely. The trick simply
        // continues and the pile is discarded at the end.
        this._event({ type: 'safeDiscard', playerId, suit: card.suit });
        if (this.trick.cards.length >= this.trick.expected.length) {
          this.beginResolve({ kind: 'normal', winnerId: this.trick.dangerPlayerId });
        } else {
          this.advanceTurn(playerId);
        }
      } else {
        // A cut ends the trick, but the cutting card stays on show with the
        // rest of the trick until the settle timer fires.
        this.beginResolve({
          kind: 'tochoo',
          throwerId: playerId,
          pickerId: this.trick.dangerPlayerId,
        });
      }
    } else if (this.trick.cards.length >= this.trick.expected.length) {
      this.beginResolve({ kind: 'normal', winnerId: this.trick.dangerPlayerId });
    } else {
      this.advanceTurn(playerId);
    }

    return { ok: true };
  }

  /**
   * Hold a completed trick on the table for a beat so every player (including
   * the one who played the final card) sees the full trick before it is
   * discarded or picked up. Normal play is paused until finishResolve() runs.
   */
  beginResolve({ kind, winnerId = null, throwerId = null, pickerId = null }) {
    const delay = kind === 'tochoo'
      ? GameEngine.TOCHOO_REVEAL_MS
      : GameEngine.TRICK_REVEAL_MS;
    this.resolving = {
      kind,
      trickNumber: this.trickNumber,
      winnerId: kind === 'normal' ? winnerId : null,
      throwerId: kind === 'tochoo' ? throwerId : null,
      pickerId: kind === 'tochoo' ? pickerId : null,
      resolveAt: Date.now() + delay,
    };
    this.turnPlayerId = null;
    this.turnDeadline = null;
    this.pendingAsk = null;
    this.askDeadline = null;
  }

  /**
   * Finish a held trick: discard it (normal) or hand the pile to the picker
   * (Faahhhh!). Called by the room timer once resolveAt has passed.
   */
  finishResolve() {
    if (this.phase !== 'playing' || !this.resolving) {
      return { ok: false, error: 'No trick is settling.', code: 'NO_RESOLVE' };
    }
    const held = this.resolving;
    this.resolving = null;
    if (held.kind === 'tochoo') this.resolveTochoo(held.throwerId);
    else this.resolveNormal();
    return { ok: true, kind: held.kind };
  }

  /** Pick and play a random legal card for a player (turn timer / host skip). */
  autoPlayCard(playerId) {
    if (this.phase !== 'playing' || this.resolving || this.pendingAsk || this.turnPlayerId !== playerId) return null;
    const player = this.playerById(playerId);
    if (!player || player.safe || player.left || !player.hand.length) return null;

    let candidates = player.hand;
    if (this.trick.leadSuit) {
      const follow = player.hand.filter((c) => c.suit === this.trick.leadSuit);
      if (follow.length) candidates = follow;
    }
    if (!candidates.length) return null;

    const card = candidates[crypto.randomInt(candidates.length)];
    const seq = this.turnSeq;
    const result = this.playCard(playerId, card.id, seq);
    return result.ok ? publicCard(card) : null;
  }

  // ------------------------------------------------------- ask for last card

  /**
   * Who (if anyone) the current player may ask for their last card right now.
   * Allowed only on your own turn, once per turn, when the next active player
   * in seat order holds exactly one card, and no other ask is pending.
   */
  askTargetFor(askerId) {
    if (this.phase !== 'playing' || this.resolving || this.pendingAsk) return null;
    if (this.turnPlayerId !== askerId) return null;
    if (this.askUsedSeq === this.turnSeq) return null;
    const asker = this.playerById(askerId);
    if (!asker || asker.left || asker.safe) return null;
    const nextId = this.nextActiveAfter(askerId);
    if (!nextId || nextId === askerId) return null;
    const next = this.playerById(nextId);
    if (!next || next.left || next.safe || next.hand.length !== 1) return null;
    return next;
  }

  /**
   * Ask the next player for their last card. Their answer is handled by
   * respondAsk(): giving it makes them instantly safe (next placement); keeping
   * it means they play on with that single card on their turn.
   */
  askLastCard(askerId) {
    if (this.phase !== 'playing') {
      return { ok: false, error: 'The game is not running.', code: 'NOT_PLAYING' };
    }
    if (this.resolving) {
      return {
        ok: false,
        error: 'The trick is being settled \u2014 wait a moment.',
        code: 'RESOLVING',
      };
    }
    const asker = this.playerById(askerId);
    if (!asker || asker.left) {
      return { ok: false, error: 'Player not found in this room.', code: 'NO_PLAYER' };
    }
    if (this.pendingAsk) {
      return { ok: false, error: 'A card request is already waiting for an answer.', code: 'ASK_PENDING' };
    }
    if (this.turnPlayerId !== askerId) {
      return { ok: false, error: 'It is not your turn.', code: 'OUT_OF_TURN' };
    }
    if (this.askUsedSeq === this.turnSeq) {
      return { ok: false, error: 'You can only ask once per turn.', code: 'ASK_USED' };
    }
    const target = this.askTargetFor(askerId);
    if (!target) {
      return {
        ok: false,
        error: 'You can only ask the next player when they have exactly one card left.',
        code: 'ASK_NOT_ALLOWED',
      };
    }

    const deadline = Date.now() + GameEngine.ASK_TIMEOUT_MS;
    this.pendingAsk = { askerId, targetId: target.id, deadline };
    this.askDeadline = deadline;
    this.askUsedSeq = this.turnSeq;
    this.turnDeadline = null; // the turn timer pauses while the request is open
    this._event({
      type: 'lastCardAsked',
      askerId,
      targetId: target.id,
      deadline,
    });
    return { ok: true, targetId: target.id, deadline };
  }

  respondAsk(targetId, give, { timedOut = false } = {}) {
    if (this.phase !== 'playing') {
      return { ok: false, error: 'The game is not running.', code: 'NOT_PLAYING' };
    }
    const ask = this.pendingAsk;
    if (!ask) {
      return { ok: false, error: 'There is no card request to answer.', code: 'NO_ASK' };
    }
    if (ask.targetId !== targetId) {
      return { ok: false, error: 'This card request is not for you.', code: 'NOT_TARGET' };
    }
    return this.resolveAsk(Boolean(give) && !timedOut, { timedOut });
  }

  resolveAsk(give, { timedOut = false } = {}) {
    const ask = this.pendingAsk;
    if (!ask) return { ok: false, error: 'There is no card request to answer.', code: 'NO_ASK' };
    const { askerId, targetId } = ask;
    this.pendingAsk = null;
    this.askDeadline = null;

    const asker = this.playerById(askerId);
    const target = this.playerById(targetId);
    const gave = Boolean(give);

    this._event({
      type: 'lastCardResponse',
      askerId,
      targetId,
      gave,
      timedOut: Boolean(timedOut),
    });

    if (
      gave &&
      !timedOut &&
      asker && !asker.left && !asker.safe &&
      target && !target.left && !target.safe &&
      target.hand.length === 1
    ) {
      const card = target.hand.pop();
      asker.hand.push(card);
      sortHand(asker.hand);
      this._event({ type: 'lastCardGiven', askerId, targetId, card: publicCard(card) });

      // The giver is done: if they had not played yet in the current trick,
      // drop them from its rotation so play skips straight past them.
      if (this.trick) {
        const alreadyPlayed = this.trick.cards.some((c) => c.playerId === targetId);
        if (!alreadyPlayed) {
          this.trick.expected = this.trick.expected.filter((id) => id !== targetId);
        }
      }

      // Handing over the last card finishes the giver immediately: they take
      // the next placement and the asker is left holding the extra card.
      target.safe = true;
      this.placements.push(targetId);
      target.place = this.placements.length;
      this._event({
        type: 'playerSafe',
        playerId: targetId,
        place: target.place,
        reason: 'gaveLastCard',
      });
    }

    if (this.phase !== 'playing') return { ok: true, gave };

    const active = this.activePlayers();
    if (active.length <= 1) {
      this.endGame(active.length === 1 ? active[0].id : this.fallbackDonkey());
      return { ok: true, gave };
    }

    // The asker keeps the turn; give them a fresh turn-timer window.
    this.turnDeadline = this.settings.turnTimer > 0
      ? Date.now() + this.settings.turnTimer * 1000
      : null;
    return { ok: true, gave };
  }

  advanceTurn(fromId) {
    const expected = this.trick.expected;
    const played = new Set(this.trick.cards.map((c) => c.playerId));
    const index = expected.indexOf(fromId);

    let next = null;
    for (let step = 1; step <= expected.length; step += 1) {
      const candidate = expected[(index + step) % expected.length];
      if (!played.has(candidate)) {
        next = candidate;
        break;
      }
    }

    if (!next) {
      this.beginResolve({ kind: 'normal', winnerId: this.trick.dangerPlayerId });
      return;
    }

    this.turnPlayerId = next;
    this.turnSeq += 1;
    this.turnDeadline = this.settings.turnTimer > 0
      ? Date.now() + this.settings.turnTimer * 1000
      : null;

    this._event({
      type: 'turnStarted',
      playerId: next,
      turnSeq: this.turnSeq,
      deadline: this.turnDeadline,
      trickNumber: this.trickNumber,
    });
  }

  // --------------------------------------------------------------- resolution

  resolveNormal() {
    this.resolving = null;
    const trick = this.trick;
    const winnerId = trick.dangerPlayerId;
    const discarded = trick.cards.length;

    this.discardCount += discarded;

    this._event({
      type: 'trickWon',
      winnerId,
      discarded,
      leadSuit: trick.leadSuit,
    });

    this.markSafePlayers(null);

    const active = this.activePlayers();
    if (active.length <= 1) {
      this.endGame(active.length === 1 ? active[0].id : this.fallbackDonkey());
      return;
    }

    let leader = winnerId;
    const winner = this.playerById(leader);
    if (!winner || winner.safe || winner.left) leader = this.nextActiveAfter(leader);
    if (!leader) leader = active[0].id;


    this.startTrick(leader, false);
  }

  resolveTochoo(throwerId) {
    this.resolving = null;
    const trick = this.trick;
    const pickerId = trick.dangerPlayerId;
    const picker = pickerId ? this.playerById(pickerId) : null;
    const picked = trick.cards.map((c) => c.card);

    if (picker && !picker.left) {
      picker.hand.push(...picked);
      sortHand(picker.hand);
    }

    this._event({
      type: 'tochoo',
      throwerId,
      pickerId: picker && !picker.left ? pickerId : null,
      pickedCount: picker && !picker.left ? picked.length : 0,
      leadSuit: trick.leadSuit,
    });

    // Everyone except the picker may have shed their last card.
    this.markSafePlayers(pickerId);

    const active = this.activePlayers();
    if (active.length <= 1) {
      this.endGame(active.length === 1 ? active[0].id : this.fallbackDonkey());
      return;
    }

    let leader =
      this.settings.tochooLead === 'thrower' ? throwerId : pickerId || throwerId;
    const leaderPlayer = this.playerById(leader);
    if (!leaderPlayer || leaderPlayer.safe || leaderPlayer.left) {
      leader = this.nextActiveAfter(leader);
    }
    if (!leader) leader = active[0].id;

    this.startTrick(leader, false);
  }

  markSafePlayers(exceptId) {
    // Everyone who emptied their hand in this resolution goes safe in the order
    // they played their final card (seat order breaks any remaining tie), so
    // placements are 1st, 2nd, 3rd, ... in the order players finish.
    const emptied = this.players.filter(
      (p) => !p.left && !p.safe && p.id !== exceptId && p.hand.length === 0,
    );
    if (!emptied.length) return;

    const orderOf = new Map();
    if (this.trick) {
      for (const c of this.trick.cards) {
        if (c.playerId && !orderOf.has(c.playerId)) orderOf.set(c.playerId, c.order);
      }
    }
    emptied.sort((a, b) => {
      const ao = orderOf.has(a.id) ? orderOf.get(a.id) : Number.MAX_SAFE_INTEGER;
      const bo = orderOf.has(b.id) ? orderOf.get(b.id) : Number.MAX_SAFE_INTEGER;
      if (ao !== bo) return ao - bo;
      return a.seat - b.seat;
    });

    for (const p of emptied) {
      p.safe = true;
      this.placements.push(p.id);
      p.place = this.placements.length;
      this._event({ type: 'playerSafe', playerId: p.id, place: p.place });
    }
  }

  fallbackDonkey() {
    const last = this.trick && this.trick.cards.length
      ? this.trick.cards[this.trick.cards.length - 1].playerId
      : null;
    if (last && this.playerById(last)) return last;
    const seated = this.players.filter((p) => !p.left);
    return seated.length ? seated[0].id : null;
  }

  endGame(donkeyId) {
    if (this.phase === 'ended') return;
    this.phase = 'ended';
    this.endedAt = Date.now();
    this.turnPlayerId = null;
    this.turnDeadline = null;
    this.pendingAsk = null;
    this.askDeadline = null;
    this.resolving = null;
    this.turnSeq += 1;
    this.donkeyId = donkeyId || this.fallbackDonkey();
    const loser = this.playerById(this.donkeyId);
    const cardCount = loser ? loser.hand.length : 0;

    this._event({
      type: 'gameOver',
      donkeyId: this.donkeyId,
      cardCount,
      trickNumber: this.trickNumber,
    });
  }

  // ---------------------------------------------------------------- presence

  nextActiveAfter(playerId) {
    const seated = this.players
      .filter((p) => !p.left)
      .sort((a, b) => a.seat - b.seat);
    if (!seated.length) return null;

    const index = seated.findIndex((p) => p.id === playerId);
    if (index === -1) {
      const first = seated.find((p) => !p.safe);
      return first ? first.id : null;
    }

    for (let step = 1; step <= seated.length; step += 1) {
      const candidate = seated[(index + step) % seated.length];
      if (!candidate.safe && !candidate.left) return candidate.id;
    }
    return null;
  }

  recomputeDanger() {
    if (!this.trick || !this.trick.leadSuit) {
      if (this.trick) {
        this.trick.dangerPlayerId = null;
        this.trick.dangerRankValue = 0;
      }
      return;
    }
    let bestId = null;
    let bestValue = -1;
    for (const played of this.trick.cards) {
      const p = this.playerById(played.playerId);
      if (!p || p.left) continue;
      if (played.card.suit !== this.trick.leadSuit) continue;
      const value = RANK_VALUE[played.card.rank];
      if (value > bestValue) {
        bestValue = value;
        bestId = played.playerId;
      }
    }
    this.trick.dangerPlayerId = bestId;
    this.trick.dangerRankValue = bestValue < 0 ? 0 : bestValue;
  }

  /** Called when a player explicitly leaves (or is kicked) during a game. */
  removePlayer(playerId) {
    const player = this.playerById(playerId);
    if (!player) return;

    player.left = true;
    if (player.safe) {
      // A player who already finished keeps their placement and is not crowned
      // the Katthe just because they walked out.
    } else {
      player.safe = true;
    }
    player.hand = [];
    player.connected = false;

    // A pending last-card request dies with either participant.
    if (this.pendingAsk && (this.pendingAsk.askerId === playerId || this.pendingAsk.targetId === playerId)) {
      const ask = this.pendingAsk;
      this.pendingAsk = null;
      this.askDeadline = null;
      this._event({
        type: 'lastCardCancelled',
        askerId: ask.askerId,
        targetId: ask.targetId,
        reason: playerId === ask.askerId ? 'askerLeft' : 'targetLeft',
      });
      if (this.phase === 'playing' && this.turnPlayerId && this.turnPlayerId !== playerId) {
        this.turnDeadline = this.settings.turnTimer > 0
          ? Date.now() + this.settings.turnTimer * 1000
          : null;
      }
    }

    if (this.phase !== 'playing' || !this.trick) return;

    const trick = this.trick;
    const expectedBefore = [...trick.expected];
    const index = expectedBefore.indexOf(playerId);
    const hadPlayed = trick.cards.some((c) => c.playerId === playerId);

    trick.expected = expectedBefore.filter((id) => id !== playerId);

    if (trick.dangerPlayerId === playerId) this.recomputeDanger();
    if (trick.leaderId === playerId && trick.leadSuit === null) {
      trick.leaderId = trick.expected[0] || null;
    }

    const active = this.activePlayers();
    if (active.length <= 1) {
      this.endGame(active.length === 1 ? active[0].id : this.fallbackDonkey());
      return;
    }

    if (this.resolving) {
      // Someone walked out while the final card was still on show. Keep the
      // pause going (the settle timer will finish it) and make sure the
      // resolution does not point at the player who just left.
      if (this.resolving.winnerId === playerId) this.resolving.winnerId = trick.dangerPlayerId;
      if (this.resolving.pickerId === playerId) this.resolving.pickerId = trick.dangerPlayerId;
      return;
    }

    if (this.turnPlayerId === playerId) {
      const played = new Set(trick.cards.map((c) => c.playerId));
      let next = null;
      for (let step = 1; step <= expectedBefore.length; step += 1) {
        const candidate = expectedBefore[(index + step) % expectedBefore.length];
        if (
          candidate !== playerId &&
          trick.expected.includes(candidate) &&
          !played.has(candidate)
        ) {
          next = candidate;
          break;
        }
      }

      if (next) {
        this.turnPlayerId = next;
        this.turnSeq += 1;
        this.turnDeadline = this.settings.turnTimer > 0
          ? Date.now() + this.settings.turnTimer * 1000
          : null;
        this._event({
          type: 'turnStarted',
          playerId: next,
          turnSeq: this.turnSeq,
          deadline: this.turnDeadline,
          trickNumber: this.trickNumber,
        });
      } else if (trick.expected.length && trick.cards.length >= trick.expected.length) {
        this.beginResolve({ kind: 'normal', winnerId: trick.dangerPlayerId });
      }
      return;
    }

    if (trick.expected.length && trick.cards.length >= trick.expected.length) {
      this.beginResolve({ kind: 'normal', winnerId: trick.dangerPlayerId });
    } else if (!hadPlayed && trick.expected.length === 0) {
      this.endGame(this.fallbackDonkey());
    }
  }

  // ------------------------------------------------------------------- state

  getStateFor(playerId) {
    const you = this.playerById(playerId);
    const trick = this.trick;

    return {
      phase: this.phase,
      trickNumber: this.trickNumber,
      deckCount: this.deckCount,
      discardCount: this.discardCount,
      turnPlayerId: this.turnPlayerId,
      turnSeq: this.turnSeq,
      turnDeadline: this.turnDeadline,
      askDeadline: this.askDeadline,
      pendingAsk: this.pendingAsk
        ? {
            askerId: this.pendingAsk.askerId,
            targetId: this.pendingAsk.targetId,
            deadline: this.pendingAsk.deadline,
          }
        : null,
      resolving: this.resolving
        ? {
            kind: this.resolving.kind,
            trickNumber: this.resolving.trickNumber,
            winnerId: this.resolving.winnerId,
            throwerId: this.resolving.throwerId,
            pickerId: this.resolving.pickerId,
            resolveAt: this.resolving.resolveAt,
          }
        : null,
      placements: [...this.placements],
      serverTime: Date.now(),
      settings: { ...this.settings },
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        seat: p.seat,
        cardCount: p.hand.length,
        safe: Boolean(p.safe),
        place: Number.isInteger(p.place) ? p.place : null,
        voice: Boolean(p.voice),
        connected: Boolean(p.connected),
        isHost: p.id === this.room.hostId,
        isYou: p.id === playerId,
        left: Boolean(p.left),
      })),
      trick: trick
        ? {
            leaderId: trick.leaderId,
            leadSuit: trick.leadSuit,
            dangerPlayerId: trick.dangerPlayerId,
            isFirstTrick: trick.isFirstTrick,
            cards: trick.cards.map((c) => ({
              playerId: c.playerId,
              card: publicCard(c.card),
              order: c.order,
            })),
          }
        : null,
      you: you
        ? {
            id: you.id,
            name: you.name,
            hand: sortHand([...you.hand]).map(publicCard),
            safe: Boolean(you.safe),
            place: Number.isInteger(you.place) ? you.place : null,
            voice: Boolean(you.voice),
            isHost: you.id === this.room.hostId,
            connected: Boolean(you.connected),
            askTargetId: (() => {
              const target = this.askTargetFor(playerId);
              return target ? target.id : null;
            })(),
          }
        : null,
      donkeyId: this.donkeyId,
      log: this.log.slice(-30),
    };
  }
}

module.exports = { GameEngine, publicCard };
