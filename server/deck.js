'use strict';

const crypto = require('crypto');
const { SUITS, RANKS, SUIT_ORDER, RANK_VALUE } = require('./constants');

/**
 * Dynamic multi-deck scaling.
 * The spec's precise formula is Math.ceil(playerCount / 6). Hosts can override
 * this with an explicit deck count in the room settings.
 */
function decksForPlayerCount(playerCount) {
  return Math.max(1, Math.ceil(playerCount / 6));
}

/** Build `count` standard 52-card decks. Every card gets a globally unique id. */
function buildDeck(count) {
  const cards = [];
  for (let deck = 0; deck < count; deck += 1) {
    for (const suit of SUITS) {
      for (const rank of RANKS) {
        cards.push({
          id: `${suit}-${rank}-${deck}`,
          suit,
          rank,
        });
      }
    }
  }
  return cards;
}

/** Cryptographically secure Fisher-Yates shuffle (in place). */
function shuffle(cards) {
  for (let i = cards.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1); // 0 <= j <= i
    const tmp = cards[i];
    cards[i] = cards[j];
    cards[j] = tmp;
  }
  return cards;
}

/** Suit first (S,H,D,C) then rank high-to-low. Stable by id for multi-deck ties. */
function sortHand(hand) {
  return hand.sort((a, b) => {
    const suitDiff = SUIT_ORDER[a.suit] - SUIT_ORDER[b.suit];
    if (suitDiff !== 0) return suitDiff;
    const rankDiff = RANK_VALUE[b.rank] - RANK_VALUE[a.rank];
    if (rankDiff !== 0) return rankDiff;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

module.exports = { decksForPlayerCount, buildDeck, shuffle, sortHand };
