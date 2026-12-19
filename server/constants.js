'use strict';

const SUITS = ['S', 'H', 'D', 'C'];

const SUIT_META = {
  S: { symbol: '\u2660', name: 'Spades', color: 'black' },
  H: { symbol: '\u2665', name: 'Hearts', color: 'red' },
  D: { symbol: '\u2666', name: 'Diamonds', color: 'red' },
  C: { symbol: '\u2663', name: 'Clubs', color: 'black' },
};

// Ascending strength. A is highest.
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

const RANK_VALUE = Object.fromEntries(RANKS.map((rank, index) => [rank, index + 2]));

const SUIT_ORDER = { S: 0, H: 1, D: 2, C: 3 };

const MIN_PLAYERS = 2;

const MAX_NAME_LENGTH = 18;

const ROOM_CODE_LENGTH = 5;
// Unambiguous uppercase alphanumerics (no I, O, 0 or 1).
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const TURN_TIMERS = [0, 15, 30];

const DEFAULT_SETTINGS = Object.freeze({
  firstRoundSafe: true,
  turnTimer: 0,
  deckMode: 'auto',
  tochooLead: 'picker',
});

const REACTIONS = ['\uD83D\uDE05', '\uD83D\uDE2D', '\uD83D\uDD25', '\uD83E\uDECF', '\uD83D\uDE02', 'Hurry up!'];

const MAX_DECKS = 6;

module.exports = {
  SUITS,
  SUIT_META,
  RANKS,
  RANK_VALUE,
  SUIT_ORDER,
  MIN_PLAYERS,
  MAX_NAME_LENGTH,
  ROOM_CODE_LENGTH,
  ROOM_CODE_ALPHABET,
  TURN_TIMERS,
  DEFAULT_SETTINGS,
  REACTIONS,
  MAX_DECKS,
};
