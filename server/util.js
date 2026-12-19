'use strict';

const { MAX_NAME_LENGTH, ROOM_CODE_LENGTH, ROOM_CODE_ALPHABET, TURN_TIMERS, MIN_PLAYERS, MAX_DECKS } = require('./constants');

/** Trim, collapse whitespace, strip control chars and angle brackets. */
function sanitizeName(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u001F\u007F<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME_LENGTH);
}

function normalizeRoomCode(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, ROOM_CODE_LENGTH);
}

function isValidRoomCode(code) {
  return (
    typeof code === 'string' &&
    code.length === ROOM_CODE_LENGTH &&
    [...code].every((ch) => ROOM_CODE_ALPHABET.includes(ch))
  );
}

function isValidTurnTimer(value) {
  const n = Number(value);
  return TURN_TIMERS.includes(n) ? n : null;
}

function isValidDeckMode(value) {
  if (value === 'auto') return 'auto';
  const n = Number(value);
  if (Number.isInteger(n) && n >= 1 && n <= MAX_DECKS) return String(n);
  return null;
}

module.exports = {
  sanitizeName,
  normalizeRoomCode,
  isValidRoomCode,
  isValidTurnTimer,
  isValidDeckMode,
  MIN_PLAYERS,
};
