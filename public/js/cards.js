// Crisp inline-SVG playing cards (no image assets, no external fonts).

export const SUIT_META = {
  S: { symbol: '\u2660', name: 'Spades', red: false },
  H: { symbol: '\u2665', name: 'Hearts', red: true },
  D: { symbol: '\u2666', name: 'Diamonds', red: true },
  C: { symbol: '\u2663', name: 'Clubs', red: false },
};

export const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

const SUIT_ORDER = { S: 0, H: 1, D: 2, C: 3 };
const RANK_VALUE = Object.fromEntries(RANKS.map((rank, i) => [rank, i + 2]));

/** Suit art drawn in a 24x24 box. */
function suitShape(suit, color = 'currentColor') {
  switch (suit) {
    case 'H':
      return `<path fill="${color}" d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>`;
    case 'D':
      return `<path fill="${color}" d="M12 1.8c2.2 3.3 5.4 6.7 8.6 10.2-3.2 3.5-6.4 6.9-8.6 10.2-2.2-3.3-5.4-6.7-8.6-10.2C6.6 8.5 9.8 5.1 12 1.8z"/>`;
    case 'S':
      return `<path fill="${color}" d="M12 2C9.2 5.6 3 9.2 3 13.7 3 16.6 5.2 18.8 8.1 18.8c1.4 0 2.7-.6 3.6-1.6-.1 1.9-.9 3.5-2.5 4.8h5.6c-1.6-1.3-2.4-2.9-2.5-4.8.9 1 2.2 1.6 3.6 1.6 2.9 0 5.1-2.2 5.1-5.1C21 9.2 14.8 5.6 12 2z"/>`;
    case 'C':
    default:
      return `<g fill="${color}"><circle cx="12" cy="6.8" r="3.9"/><circle cx="6.4" cy="14.2" r="3.9"/><circle cx="17.6" cy="14.2" r="3.9"/><path d="M10.3 12h3.4l1.3 10h-6z"/></g>`;
  }
}

export function suitIcon(suit, size = 22) {
  return `<svg class="suit-svg" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true">${suitShape(suit)}</svg>`;
}

function pip(suit, cx, cy, size, color) {
  return `<g transform="translate(${cx - size / 2} ${cy - size / 2}) scale(${size / 24})">${suitShape(suit, color)}</g>`;
}

const PIPS = {
  '2': [[50, 48], [50, 94]],
  '3': [[50, 44], [50, 71], [50, 98]],
  '4': [[33, 46], [67, 46], [33, 96], [67, 96]],
  '5': [[33, 46], [67, 46], [50, 71], [33, 96], [67, 96]],
  '6': [[33, 43], [67, 43], [33, 72], [67, 72], [33, 101], [67, 101]],
  '7': [[33, 42], [67, 42], [50, 58], [33, 80], [67, 80], [33, 101], [67, 101]],
  '8': [[33, 40], [67, 40], [50, 54], [33, 70], [67, 70], [50, 86], [33, 102], [67, 102]],
  '9': [[33, 40], [67, 40], [33, 61], [67, 61], [50, 71.5], [33, 82], [67, 82], [33, 103], [67, 103]],
  '10': [[33, 40], [67, 40], [50, 51], [33, 63], [67, 63], [33, 85], [67, 85], [50, 95], [33, 106], [67, 106]],
};

export function cardSVG(card) {
  const meta = SUIT_META[card.suit] || SUIT_META.S;
  const color = meta.red ? '#c4273a' : '#1c2233';
  const rank = card.rank;
  const rankSize = rank === '10' ? 18 : 22;
  const corner = `
    <text x="10" y="25" font-family="Georgia, 'Times New Roman', serif" font-size="${rankSize}" font-weight="700" fill="${color}">${rank}</text>
    ${pip(card.suit, 16.5, 39, 13, color)}`;

  let center = '';
  if (PIPS[rank]) {
    center = PIPS[rank].map(([x, y]) => pip(card.suit, x, y, 12.5, color)).join('');
  } else if (rank === 'A') {
    center =
      `<circle cx="50" cy="82" r="25" fill="${meta.red ? '#fbe9ec' : '#eceff5'}" opacity=".75"/>` +
      pip(card.suit, 50, 82, 42, color);
  } else {
    center =
      `<rect x="28" y="35" width="44" height="72" rx="7" fill="${meta.red ? '#fdf1f2' : '#f0f2f7'}" stroke="${color}" stroke-opacity=".3"/>` +
      `<text x="50" y="70" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="30" font-weight="700" fill="${color}">${rank}</text>` +
      pip(card.suit, 50, 90, 16, color);
  }

  return `<svg class="card-svg" viewBox="0 0 100 142" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">
    <rect x="1.4" y="1.4" width="97.2" height="139.2" rx="8.5" fill="#fbfaf4" stroke="#cfc8b6" stroke-width="1.4"/>
    ${corner}
    <g transform="rotate(180 50 71)">${corner}</g>
    ${center}
  </svg>`;
}

export function cardBackSVG() {
  return `<svg class="card-svg card-back-svg" viewBox="0 0 100 142" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <pattern id="kattheBack" width="14" height="14" patternUnits="userSpaceOnUse">
        <path d="M7 0L14 7L7 14L0 7Z" fill="none" stroke="#e8c36a" stroke-opacity=".26" stroke-width="1"/>
      </pattern>
    </defs>
    <rect x="1.4" y="1.4" width="97.2" height="139.2" rx="8.5" fill="#14233f" stroke="#cfc8b6" stroke-width="1.2"/>
    <rect x="6" y="6" width="88" height="130" rx="6" fill="#7a1f2b"/>
    <rect x="6" y="6" width="88" height="130" rx="6" fill="url(#kattheBack)"/>
    <rect x="10" y="10" width="80" height="122" rx="4" fill="none" stroke="#e8c36a" stroke-opacity=".8" stroke-width="1.4"/>
    <circle cx="50" cy="71" r="19" fill="#14233f" stroke="#e8c36a" stroke-width="1.6"/>
    <text x="50" y="79" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="22" font-weight="700" fill="#e8c36a">K</text>
  </svg>`;
}

export function cardLabel(card) {
  const meta = SUIT_META[card.suit] || SUIT_META.S;
  return `${card.rank}${meta.symbol}`;
}

/** Suit first (S,H,D,C), then rank high-to-low. */
export function sortHand(hand) {
  return [...hand].sort((a, b) => {
    const suitDiff = SUIT_ORDER[a.suit] - SUIT_ORDER[b.suit];
    if (suitDiff !== 0) return suitDiff;
    const rankDiff = RANK_VALUE[b.rank] - RANK_VALUE[a.rank];
    if (rankDiff !== 0) return rankDiff;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}
