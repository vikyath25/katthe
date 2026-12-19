import { io } from './vendor/socket.io.esm.min.js';
import { SUIT_META, sortHand, cardSVG, cardLabel, suitIcon } from './cards.js';
import { Sound } from './sound.js';
import { VoiceChat } from './voice.js';

const $ = (sel, root = document) => root.querySelector(sel);
const ASK_TIMEOUT_MS = 15000;
const SESSION_KEY = 'katthe.session.v1';
const NAME_KEY = 'katthe.name.v1';
const LEGACY_SESSION_KEY = 'donkey.session.v1';
const LEGACY_NAME_KEY = 'donkey.name.v1';
const SERVER_KEY = 'katthe.server.v1';
const DEV_KEY_KEY = 'katthe.devkey.v1';
const REACTIONS = ['\uD83D\uDE05', '\uD83D\uDE2D', '\uD83D\uDD25', '\uD83E\uDECF', '\uD83D\uDE02', 'Hurry up!'];
const SUIT_NAMES = { S: 'Spades', H: 'Hearts', D: 'Diamonds', C: 'Clubs' };

const els = {
  topbar: $('#topbar'),
  roomCodeText: $('#room-code-text'),
  btnRoomChip: $('#btn-room-chip'),
  btnLog: $('#btn-log'),
  btnSound: $('#btn-sound'),
  btnLeave: $('#btn-leave'),
  logDrawer: $('#log-drawer'),
  logList: $('#log-list'),
  btnLogClose: $('#btn-log-close'),

  screenHome: $('#screen-home'),
  inputName: $('#input-name'),
  btnCreate: $('#btn-create'),
  formJoin: $('#form-join'),
  inputCode: $('#input-code'),
  btnJoin: $('#btn-join'),
  homeError: $('#home-error'),
  heroCards: $('#hero-cards'),

  screenLobby: $('#screen-lobby'),
  lobbyCode: $('#lobby-code'),
  lobbyCodeText: $('#lobby-code-text'),
  btnCopyLink: $('#btn-copy-link'),
  lobbyPlayers: $('#lobby-players'),
  lobbyCount: $('#lobby-count'),
  lobbyHint: $('#lobby-hint'),
  lobbyHostTag: $('#lobby-host-tag'),
  settingsForm: $('#settings-form'),
  setTimer: $('#set-timer'),
  setFirstSafe: $('#set-first-safe'),
  setDecks: $('#set-decks'),
  setTochooLead: $('#set-tochoo-lead'),
  btnStart: $('#btn-start'),
  startHint: $('#start-hint'),

  screenGame: $('#screen-game'),
  tableFelt: $('.table-felt'),
  opponents: $('#opponents'),
  leadSuit: $('#lead-suit'),
  trickCards: $('#trick-cards'),
  tableMeta: $('#table-meta'),
  me: $('#me'),
  pile: $('#pile'),
  hand: $('#hand'),
  turnStatus: $('#turn-status'),
  turnTimer: $('#turn-timer'),
  turnTimerFill: $('#turn-timer-fill'),
  turnTimerText: $('#turn-timer-text'),
  btnReactions: $('#btn-reactions'),
  reactionsBar: $('#reactions-bar'),
  btnVoicePacks: $('#btn-voicepacks'),
  voicePacksPanel: $('#voicepacks-panel'),
  voicePacksList: $('#voicepacks-list'),
  btnPackAdd: $('#btn-pack-add'),
  packForm: $('#voicepack-form'),
  packName: $('#pack-name'),
  packFile: $('#pack-file'),
  packKey: $('#pack-key'),
  btnPackSave: $('#btn-pack-save'),
  packFormMsg: $('#pack-form-msg'),
  btnAsk: $('#btn-ask'),
  btnSkip: $('#btn-skip'),

  askOverlay: $('#ask-overlay'),
  askTitle: $('#ask-title'),
  askSub: $('#ask-sub'),
  askGive: $('#btn-ask-give'),
  askKeep: $('#btn-ask-keep'),
  askCountFill: $('#ask-count-fill'),
  askCountText: $('#ask-count-text'),
  btnVoice: $('#btn-voice'),
  voiceLayer: $('#voice-layer'),

  screenDonkey: $('#screen-donkey'),
  donkeyBurst: $('#donkey-burst'),
  donkeyEmoji: $('#donkey-emoji'),
  donkeyTitle: $('#donkey-title'),
  donkeySub: $('#donkey-sub'),
  donkeyEscaped: $('#donkey-escaped'),
  btnRematch: $('#btn-rematch'),
  btnToLobby: $('#btn-to-lobby'),
  btnDonkeyLeave: $('#btn-donkey-leave'),
  donkeyWait: $('#donkey-wait'),

  toasts: $('#toasts'),
  banner: $('#banner'),
  floatLayer: $('#float-layer'),
  netOverlay: $('#net-overlay'),
  netText: $('#net-text'),
};

const app = {
  socket: null,
  state: null,
  session: loadSession(),
  timerOffset: 0,
  lastOpponentsKey: '',
  lastTrickKey: '',
  lastHandKey: '',
  playPending: false,
  selectedCardId: null,
  swipe: null,
  lastCardActivate: 0,
  reactionCooldown: 0,
  packCooldown: 0,
  reactionsOpen: false,
  packsOpen: false,
  packsKey: '',
  packFormOpen: false,
  packSaving: false,
  devKey: '',
  logOpen: false,
  bannerTimer: null,
  prevPhase: null,
  connectErrors: 0,
  serverUrl: '',
  askPending: false,
  askAnswerPending: false,
  voiceAnnouncing: false,
  lastDonkeyKey: '',
};

const voice = new VoiceChat({
  sendSignal: (to, data) => {
    if (app.socket && app.socket.connected) app.socket.emit('voiceSignal', { to, data });
  },
  onChange: () => renderVoiceButton(),
  onNotice: (message) => showToast(message, 'info', 2600),
});

// ------------------------------------------------------------------ helpers

function loadSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY) || localStorage.getItem(LEGACY_SESSION_KEY);
    const s = raw ? JSON.parse(raw) : null;
    if (s && typeof s.code === 'string' && s.code.length === 5 && typeof s.token === 'string') {
      const session = { code: s.code, token: s.token, name: typeof s.name === 'string' ? s.name : '' };
      try {
        localStorage.setItem(SESSION_KEY, JSON.stringify(session));
        localStorage.removeItem(LEGACY_SESSION_KEY);
      } catch { /* ignore */ }
      return session;
    }
  } catch { /* ignore */ }
  return null;
}
function saveSession(s) {
  app.session = s;
  try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch { /* ignore */ }
}
function clearSession() {
  app.session = null;
  try {
    localStorage.removeItem(SESSION_KEY);
    localStorage.removeItem(LEGACY_SESSION_KEY);
  } catch { /* ignore */ }
}

function emitAck(event, payload) {
  return new Promise((resolve) => {
    if (!app.socket || !app.socket.connected) {
      resolve({ ok: false, error: 'You are offline. Reconnecting\u2026' });
      return;
    }
    app.socket.timeout(8000).emit(event, payload, (err, res) => {
      if (err) resolve({ ok: false, error: 'The server did not respond. Try again.' });
      else resolve(res || { ok: false, error: 'No response from the server.' });
    });
  });
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function hueFor(str) {
  let h = 0;
  for (let i = 0; i < str.length; i += 1) h = (h * 31 + str.charCodeAt(i)) % 360;
  return h;
}

function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function nameOf(id) {
  const s = app.state;
  if (!s) return 'Someone';
  const p = s.players.find((x) => x.id === id) || (s.game && s.game.players.find((x) => x.id === id));
  return p ? p.name : 'Someone';
}

function ordinal(n) {
  const num = Number(n);
  if (!Number.isInteger(num) || num < 1) return '';
  const mod100 = num % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${num}th`;
  if (num % 10 === 1) return `${num}st`;
  if (num % 10 === 2) return `${num}nd`;
  if (num % 10 === 3) return `${num}rd`;
  return `${num}th`;
}

function avatarHTML(p, opts = {}) {
  const { turn = false, showCount = true } = opts;
  // Hosts get no crown: the only crowning at this table is the Katthe reveal.
  // Finishers wear their placement (1st, 2nd, 3rd…) instead of a plain SAFE tag.
  let badge = '';
  if (showCount) {
    if (p.safe) {
      const place = p.place ? ordinal(p.place) : '';
      badge = `<span class="safe-badge${p.place === 1 ? ' first' : ''}"${place ? ` title="${esc(place)} place — safe"` : ''}>${place || 'SAFE'}</span>`;
    } else {
      badge = `<span class="count-badge">${p.cardCount ?? 0}</span>`;
    }
  }
  return `<div class="avatar" style="--hue:${hueFor(p.name || '?')}">
    <span class="avatar-initials">${esc(initials(p.name))}</span>
    ${turn ? '<span class="turn-ring"></span>' : ''}
    ${p.voice ? '<span class="voice-badge" title="Voice chat on" aria-label="Voice chat on">\uD83C\uDFA4</span>' : ''}
    ${p.connected === false ? '<span class="offline-badge" title="Offline">\u26A1</span>' : ''}
    ${badge}
  </div>`;
}

// ------------------------------------------------------------- UI primitives

function showScreen(name) {
  const prevScreen = document.body.dataset.screen;
  document.querySelectorAll('.screen').forEach((scr) => {
    scr.classList.toggle('active', scr.id === `screen-${name}`);
  });
  document.body.dataset.screen = name;
  els.topbar.classList.toggle('hidden', name === 'home');
  if (name !== prevScreen) {
    // A new screen starts clean: no leftover turn/safe banner or stale toasts
    // hanging over the Katthe reveal or the freshly dealt table.
    clearBanner();
    els.toasts.replaceChildren();
  }
  if (name === 'home') hideLog();
  if (name !== 'game') els.askOverlay.classList.add('hidden');
  if (name !== 'game') {
    closeReactions();
    closeVoicePacks();
  }
}

function showHome() {
  app.state = null;
  app.prevPhase = null;
  app.selectedCardId = null;
  app.swipe = null;
  app.askPending = false;
  app.askAnswerPending = false;
  els.askOverlay.classList.add('hidden');
  voice.leave();
  showScreen('home');
  hideNet();
}

function showNet(text) {
  els.netText.textContent = text || 'Reconnecting\u2026';
  els.netOverlay.classList.remove('hidden');
}
function hideNet() {
  els.netOverlay.classList.add('hidden');
}

function showToast(text, variant = 'info', ttl = 3200) {
  if (!text) return;
  const node = document.createElement('div');
  node.className = `toast ${variant}`;
  node.textContent = text;
  els.toasts.appendChild(node);
  while (els.toasts.children.length > 3) els.toasts.removeChild(els.toasts.firstChild);
  window.setTimeout(() => {
    node.classList.add('out');
    window.setTimeout(() => node.remove(), 240);
  }, ttl);
}

function showBanner(text, variant = 'info', duration = 1400) {
  if (app.bannerTimer) window.clearTimeout(app.bannerTimer);
  els.banner.className = `banner ${variant}`;
  els.banner.textContent = text;
  els.banner.style.setProperty('--banner-dur', `${duration}ms`);
  // restart the CSS animation
  void els.banner.offsetWidth;
  els.banner.classList.add('show');
  app.bannerTimer = window.setTimeout(() => els.banner.classList.remove('show'), duration + 60);
}

function clearBanner() {
  if (app.bannerTimer) {
    window.clearTimeout(app.bannerTimer);
    app.bannerTimer = null;
  }
  els.banner.classList.remove('show');
}

function shakeApp() {
  els.screenGame.classList.remove('shake');
  const appRoot = $('#app');
  appRoot.classList.remove('shake');
  void appRoot.offsetWidth;
  appRoot.classList.add('shake');
  window.setTimeout(() => appRoot.classList.remove('shake'), 500);
}

async function copyText(text, okMessage = 'Copied!') {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    Sound.play('click');
    showToast(okMessage, 'ok', 1800);
  } catch {
    showToast('Could not copy. Select and copy manually.', 'warn');
  }
}

// ------------------------------------------------------------------- socket

function resolveServerUrl() {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.has('server')) {
      const value = (params.get('server') || '').trim().replace(/\/+$/, '');
      if (value) localStorage.setItem(SERVER_KEY, value);
      else localStorage.removeItem(SERVER_KEY);
      return value;
    }
    const saved = (localStorage.getItem(SERVER_KEY) || '').trim().replace(/\/+$/, '');
    if (saved) return saved;
  } catch { /* ignore */ }
  const cfg = window.KATTHE_CONFIG && window.KATTHE_CONFIG.serverUrl;
  return typeof cfg === 'string' ? cfg.trim().replace(/\/+$/, '') : '';
}

function connectSocket() {
  const serverUrl = resolveServerUrl();
  const options = {
    autoConnect: true,
    reconnection: true,
    reconnectionAttempts: Infinity,
    timeout: 8000,
    transports: ['websocket', 'polling'],
  };
  const socket = serverUrl ? io(serverUrl, options) : io(options);
  app.socket = socket;
  app.serverUrl = serverUrl;

  socket.on('connect', async () => {
    app.connectErrors = 0;
    if (app.session) {
      showNet('Rejoining your table\u2026');
      const res = await emitAck('rejoin', { code: app.session.code, token: app.session.token });
      if (res.ok) {
        saveSession({ code: res.code, token: res.token, name: res.name });
        announceVoice(); // a reconnect clears voice on the server; re-announce it
        return; // the state broadcast that follows hides the overlay
      }
      clearSession();
      showHome();
      if (res.error) showToast(res.error, 'warn');
      return;
    }
    hideNet();
    if (!app.state) showHome();
  });

  socket.on('disconnect', () => {
    if (app.state) showNet('Connection lost \u2014 reconnecting\u2026');
  });
  socket.on('connect_error', () => {
    app.connectErrors += 1;
    if (app.state) showNet('Connection lost \u2014 reconnecting\u2026');
    else if (app.connectErrors === 3) {
      const misconfigured = /\.vercel\.app$/i.test(window.location.hostname) && !app.serverUrl;
      showToast(misconfigured
        ? 'Realtime server URL is not configured \u2014 set SOCKET_URL and redeploy.'
        : 'Can\u2019t reach the game server yet \u2014 retrying\u2026', 'warn', 4200);
    }
  });

  socket.on('state', onState);
  socket.on('gameEvent', onGameEvent);
  socket.on('reaction', onReaction);
  socket.on('voicePack', onVoicePack);
  socket.on('voiceSignal', (data) => {
    if (data && typeof data.fromId === 'string') voice.handleSignal(data.fromId, data.data);
  });

  socket.on('kicked', (data) => {
    clearSession();
    voice.leave();
    showHome();
    showToast((data && data.reason) || 'You were removed from the room.', 'warn');
  });
  socket.on('sessionReplaced', () => {
    clearSession();
    voice.leave();
    showHome();
    showToast('This seat was opened in another tab or window.', 'info');
  });
  socket.on('roomClosed', () => {
    if (!app.state) return;
    clearSession();
    voice.leave();
    showHome();
    showToast('The room was closed.', 'info');
  });
}

function resetGameKeys() {
  app.lastOpponentsKey = '';
  app.lastTrickKey = '';
  app.lastHandKey = '';
  app.playPending = false;
  app.selectedCardId = null;
  app.swipe = null;
  app.askPending = false;
  app.askAnswerPending = false;
  app.lastDonkeyKey = '';
  els.askOverlay.classList.add('hidden');
  closeReactions();
  closeVoicePacks();
}

function onState(state) {
  const prev = app.state;
  const prevPhase = prev ? prev.phase : null;
  app.state = state;

  if (state.game) app.timerOffset = state.game.serverTime - Date.now();
  syncVoice(state);
  if (app.session && app.session.code !== state.code) {
    app.session = { ...app.session, code: state.code };
    try { localStorage.setItem(SESSION_KEY, JSON.stringify(app.session)); } catch { /* ignore */ }
  }

  hideNet();
  els.roomCodeText.textContent = state.code;
  els.btnLog.classList.toggle('hidden', state.phase === 'lobby');
  renderVoicePacks(state);

  if (state.phase === 'lobby') {
    if (prevPhase !== 'lobby') resetGameKeys();
    showScreen('lobby');
    renderLobby(state);
    return;
  }

  if (state.phase === 'playing') {
    if (prevPhase !== 'playing') {
      resetGameKeys();
      Sound.play('start');
    }
    showScreen('game');
    renderGame(state);
    if (app.logOpen) renderLog(state);
    return;
  }

  if (state.phase === 'ended') {
    showScreen('donkey');
    renderDonkey(state);
    if (prevPhase !== 'ended') {
      spawnConfetti();
      window.setTimeout(() => Sound.play('donkey'), 180);
    }
    if (app.logOpen) renderLog(state);
  }
}

// -------------------------------------------------------------------- lobby

function renderLobby(state) {
  const isHost = Boolean(state.you && state.you.isHost);

  els.lobbyCodeText.textContent = state.code;
  els.lobbyCount.textContent = String(state.players.length);

  els.lobbyPlayers.innerHTML = state.players.map((p) => {
    const tags = [];
    if (p.isHost) tags.push('<span class="tag gold">Host</span>');
    if (p.isYou) tags.push('<span class="tag you">You</span>');
    if (p.voice) tags.push('<span class="tag voice" title="Voice chat on">\uD83C\uDFA4 Voice</span>');
    if (!p.connected) tags.push('<span class="tag offline">Offline</span>');
    const kick = isHost && !p.isYou
      ? `<button class="kick-btn" type="button" data-kick="${esc(p.id)}" title="Remove ${esc(p.name)}" aria-label="Remove ${esc(p.name)}">\u2715</button>`
      : '';
    return `<div class="lobby-player">
      ${avatarHTML(p, { showCount: false })}
      <span class="lobby-player-name">${esc(p.name)}</span>
      ${tags.join('')}
      ${kick}
    </div>`;
  }).join('');

  els.lobbyHint.textContent = state.players.length < state.minPlayers
    ? `Share the code ${state.code}. At least ${state.minPlayers} players are needed to start.`
    : `${state.players.length} players seated. The host can start whenever everyone is ready.`;

  els.lobbyHostTag.textContent = isHost ? "You're the host" : 'Host only';
  els.lobbyHostTag.className = `tag${isHost ? ' gold' : ''}`;

  els.settingsForm.classList.toggle('readonly', !isHost);
  for (const control of [els.setTimer, els.setFirstSafe, els.setDecks, els.setTochooLead]) {
    control.disabled = !isHost;
  }
  els.setTimer.value = String(state.settings.turnTimer);
  els.setFirstSafe.checked = Boolean(state.settings.firstRoundSafe);
  els.setDecks.value = String(state.settings.deckMode);
  els.setTochooLead.value = state.settings.tochooLead;

  const autoOpt = els.setDecks.querySelector('option[value="auto"]');
  if (autoOpt) {
    const n = state.deckPreview;
    autoOpt.textContent = `Auto (${n} deck${n === 1 ? '' : 's'})`;
  }

  if (isHost) {
    els.btnStart.classList.remove('hidden');
    els.btnStart.disabled = !state.canStart;
    els.btnStart.textContent = state.canStart ? 'Start Game' : `Need ${state.minPlayers} players`;
    els.startHint.textContent = state.canStart
      ? 'Deal the cards when everyone is ready.'
      : `Waiting for at least ${state.minPlayers} players\u2026`;
  } else {
    els.btnStart.classList.add('hidden');
    els.startHint.textContent = state.canStart
      ? 'Waiting for the host to start the game\u2026'
      : `Waiting for at least ${state.minPlayers} players\u2026`;
  }

  app.logOpen = false;
  els.logDrawer.classList.add('hidden');
}

// --------------------------------------------------------------------- home

function homeError(message) {
  els.homeError.textContent = message || '';
}

function setBusy(btn, busy) {
  if (!btn.dataset.label) btn.dataset.label = btn.textContent;
  btn.disabled = busy;
  btn.textContent = busy ? 'Please wait\u2026' : btn.dataset.label;
}

async function onCreate() {
  const name = els.inputName.value.trim();
  if (!name) {
    homeError('Enter a display name first.');
    els.inputName.focus();
    return;
  }
  homeError('');
  Sound.unlock();
  setBusy(els.btnCreate, true);
  const res = await emitAck('createRoom', { name });
  setBusy(els.btnCreate, false);
  if (!res.ok) {
    homeError(res.error || 'Could not create a room.');
    return;
  }
  try { localStorage.setItem(NAME_KEY, name); } catch { /* ignore */ }
  saveSession({ code: res.code, token: res.token, name: res.name });
  Sound.play('join');
}

async function onJoin() {
  const name = els.inputName.value.trim();
  const code = els.inputCode.value.trim().toUpperCase();
  if (!name) {
    homeError('Enter a display name first.');
    els.inputName.focus();
    return;
  }
  if (!/^[A-Z0-9]{5}$/.test(code)) {
    homeError('Room codes are 5 letters/numbers, like K9X2P.');
    els.inputCode.focus();
    return;
  }
  homeError('');
  Sound.unlock();
  setBusy(els.btnJoin, true);
  const res = await emitAck('joinRoom', { code, name });
  setBusy(els.btnJoin, false);
  if (!res.ok) {
    homeError(res.error || 'Could not join that room.');
    return;
  }
  try { localStorage.setItem(NAME_KEY, name); } catch { /* ignore */ }
  saveSession({ code: res.code, token: res.token, name: res.name });
  Sound.play('join');
}

function bindHome() {
  els.btnCreate.addEventListener('click', onCreate);
  els.formJoin.addEventListener('submit', (e) => {
    e.preventDefault();
    onJoin();
  });
  els.inputCode.addEventListener('input', () => {
    els.inputCode.value = els.inputCode.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
    homeError('');
  });
  els.inputName.addEventListener('input', () => homeError(''));
  els.inputName.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (els.inputCode.value.trim()) onJoin();
    else onCreate();
  });
  els.inputCode.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      onJoin();
    }
  });
  for (const btn of [els.btnCreate, els.btnJoin]) {
    btn.addEventListener('pointerdown', () => Sound.unlock(), { once: true });
  }
}

function bindLobby() {
  const copyCode = () => {
    if (app.state) copyText(app.state.code, 'Room code copied!');
  };
  els.lobbyCode.addEventListener('click', copyCode);
  els.btnRoomChip.addEventListener('click', copyCode);
  els.btnCopyLink.addEventListener('click', () => {
    if (!app.state) return;
    copyText(`${location.origin}${location.pathname}?room=${app.state.code}`, 'Invite link copied!');
  });

  els.lobbyPlayers.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-kick]');
    if (!btn || !app.state) return;
    const id = btn.dataset.kick;
    if (!window.confirm(`Remove ${nameOf(id)} from the room?`)) return;
    const res = await emitAck('kickPlayer', { playerId: id });
    if (!res.ok) showToast(res.error || 'Could not remove that player.', 'warn');
  });

  const onSetting = async () => {
    const s = app.state;
    if (!s || !s.you || !s.you.isHost) return;
    const settings = {
      turnTimer: Number(els.setTimer.value),
      firstRoundSafe: els.setFirstSafe.checked,
      deckMode: els.setDecks.value,
      tochooLead: els.setTochooLead.value,
    };
    const res = await emitAck('updateSettings', { settings });
    if (!res.ok) {
      showToast(res.error || 'Could not update settings.', 'warn');
      if (app.state) renderLobby(app.state);
    }
  };
  [els.setTimer, els.setFirstSafe, els.setDecks, els.setTochooLead]
    .forEach((el) => el.addEventListener('change', onSetting));

  els.btnStart.addEventListener('click', async () => {
    if (!app.state || !app.state.you || !app.state.you.isHost) return;
    Sound.unlock();
    els.btnStart.disabled = true;
    const res = await emitAck('startGame', {});
    if (!res.ok) {
      els.btnStart.disabled = false;
      showToast(res.error || 'Could not start the game.', 'warn');
    }
  });
}

// ---------------------------------------------------------------- game view

function renderGame(state) {
  const g = state.game;
  if (!g || !g.you) return;
  renderOpponents(state);
  renderTrick(state);
  renderMe(state);
  renderPile(state);
  renderHand(state);
  updateTurnStatus(state);
  renderAsk(state);
  renderSkipButton(state);
  renderTimer();
}

function orderedOpponents(state) {
  const g = state.game;
  const me = g.you;
  const seated = g.players.slice().sort((a, b) => a.seat - b.seat);
  const idx = seated.findIndex((p) => p.id === me.id);
  if (idx === -1) return seated.filter((p) => p.id !== me.id);
  const rotated = [...seated.slice(idx + 1), ...seated.slice(0, idx)];
  return rotated.filter((p) => p.id !== me.id);
}

function opponentHTML(p, g, pos) {
  const isTurn = g.phase === 'playing' && p.id === g.turnPlayerId;
  const isDanger = Boolean(g.trick && g.trick.dangerPlayerId === p.id);
  const cls = ['opponent', isTurn ? 'turn' : '', p.safe ? 'safe' : '', p.connected ? '' : 'offline', isDanger ? 'danger' : '']
    .filter(Boolean).join(' ');
  const style = pos ? ` style="left:${pos.left.toFixed(2)}%;top:${pos.top.toFixed(2)}%"` : '';
  return `<div class="${cls}" data-player-id="${esc(p.id)}"${style}>
    ${avatarHTML(p, { turn: isTurn })}
    <div class="opponent-name">${esc(p.name)}</div>
    ${isTurn ? `<div class="turn-label">${p.connected ? 'thinking\u2026' : 'offline'}</div>` : ''}
  </div>`;
}

// On short landscape screens (phones) the ring has no room for the trick area,
// so every table uses the compact opponent strip there.
const SHORT_SCREEN = window.matchMedia('(max-height: 470px)');

function renderOpponents(state) {
  const g = state.game;
  const others = orderedOpponents(state);
  const compact = others.length > 6 || SHORT_SCREEN.matches;

  const key = (compact ? 'c_' : 'a_') + others.map((p) => [
    p.id, p.cardCount, p.safe ? 1 : 0, p.place || 0, p.voice ? 1 : 0, p.connected ? 1 : 0,
    p.id === g.turnPlayerId ? 1 : 0,
    g.trick && g.trick.dangerPlayerId === p.id ? 1 : 0,
  ].join(':')).join('|');

  if (key === app.lastOpponentsKey) return;
  app.lastOpponentsKey = key;

  els.opponents.classList.toggle('compact', compact);
  els.tableFelt.classList.toggle('compact-opponents', compact);

  if (compact) {
    els.opponents.innerHTML = others.map((p) => opponentHTML(p, g, null)).join('');
    return;
  }

  const n = others.length;
  els.opponents.innerHTML = others.map((p, i) => {
    const theta = n === 1 ? 270 : 180 + ((i + 1) * 180) / (n + 1);
    const rad = (theta * Math.PI) / 180;
    return opponentHTML(p, g, {
      left: 50 + 43 * Math.cos(rad),
      top: 50 + 40 * Math.sin(rad),
    });
  }).join('');
}

function renderTrick(state) {
  const g = state.game;
  const trick = g.trick;
  const cards = (trick && trick.cards) || [];
  const meId = g.you ? g.you.id : null;
  const ask = g.pendingAsk;
  const resolving = g.phase === 'playing' ? g.resolving : null;
  const turnId = g.phase === 'playing' ? g.turnPlayerId : null;

  const key = [
    g.phase,
    g.trickNumber,
    trick ? trick.leadSuit || '-' : 'none',
    trick && trick.dangerPlayerId ? trick.dangerPlayerId : '-',
    trick && trick.isFirstTrick ? 1 : 0,
    meId || '-',
    turnId || '-',
    ask ? `${ask.askerId}>${ask.targetId}` : '-',
    resolving
      ? `${resolving.kind}:${resolving.winnerId || resolving.throwerId || '-'}>${resolving.pickerId || '-'}:${resolving.resolveAt}`
      : '-',
    cards.map((c) => `${c.playerId}:${c.card.id}`).join('|'),
  ].join('_');
  if (key === app.lastTrickKey) return;
  app.lastTrickKey = key;

  // No "Trick 1, 2, 3…" counter in the middle of the table. The centre either
  // names the player we are waiting for, shows a pending last-card request,
  // announces how a completed trick is about to settle, or shows the led suit.
  const nameTag = (id) => `<b>${esc(nameOf(id))}</b>`;
  const waiting = (text) => `<span class="lead-wait">${text}</span>`;
  if (resolving) {
    if (resolving.kind === 'tochoo') {
      els.leadSuit.className = 'lead-suit cut';
      els.leadSuit.innerHTML = resolving.pickerId
        ? waiting(`<b>Faahhhh!</b> ${nameTag(resolving.throwerId)} cut \u2014 ${nameTag(resolving.pickerId)} picks up the pile\u2026`)
        : waiting(`<b>Faahhhh!</b> ${nameTag(resolving.throwerId)} cut \u2014 pile discarded\u2026`);
    } else {
      els.leadSuit.className = 'lead-suit settling';
      els.leadSuit.innerHTML = resolving.winnerId
        ? waiting(`${nameTag(resolving.winnerId)} takes the trick\u2026`)
        : waiting('Trick complete\u2026');
    }
  } else if (ask) {
    els.leadSuit.className = 'lead-suit ask';
    if (ask.targetId === meId) {
      els.leadSuit.innerHTML = '<span class="lead-wait">Your answer is needed\u2026</span>';
    } else if (ask.askerId === meId) {
      els.leadSuit.innerHTML = `<span class="lead-wait">Waiting for ${nameTag(ask.targetId)} to answer\u2026</span>`;
    } else {
      els.leadSuit.innerHTML = `<span class="lead-wait">${nameTag(ask.askerId)} asked ${nameTag(ask.targetId)} for their last card\u2026</span>`;
    }
  } else if (!trick || !cards.length) {
    els.leadSuit.className = 'lead-suit empty';
    if (turnId && turnId === meId) {
      els.leadSuit.innerHTML = '<span class="lead-wait mine">Your turn \u2014 lead any card</span>';
    } else if (turnId) {
      els.leadSuit.innerHTML = `<span class="lead-wait">Waiting for ${nameTag(turnId)}\u2026</span>`;
    } else {
      els.leadSuit.innerHTML = '<span class="lead-wait">Waiting for the next trick\u2026</span>';
    }
  } else if (trick.leadSuit) {
    const meta = SUIT_META[trick.leadSuit];
    els.leadSuit.className = 'lead-suit';
    els.leadSuit.innerHTML = `<span class="lead-orb${meta.red ? ' red' : ''}">${suitIcon(trick.leadSuit, 14)}</span><b>${SUIT_NAMES[trick.leadSuit]}</b>`;
  } else {
    els.leadSuit.className = 'lead-suit empty';
    els.leadSuit.innerHTML = '<span class="lead-wait">Lead any card</span>';
  }

  els.trickCards.classList.toggle('settling', Boolean(resolving));
  if (cards.length) {
    els.trickCards.innerHTML = cards.map((c) => {
      const isDanger = c.playerId === trick.dangerPlayerId;
      return `<div class="trick-card-wrap${isDanger ? ' danger' : ''}">
        ${isDanger ? '<span class="danger-tag">DANGER</span>' : ''}
        <div class="trick-card-face">${cardSVG(c.card)}</div>
        <div class="trick-name">${esc(nameOf(c.playerId))}</div>
      </div>`;
    }).join('');
  } else {
    els.trickCards.innerHTML = '';
  }

  els.tableMeta.innerHTML = '';
}

function renderMe(state) {
  const g = state.game;
  const me = g.you;
  const isTurn = g.phase === 'playing' && g.turnPlayerId === me.id;
  const danger = Boolean(g.trick && g.trick.dangerPlayerId === me.id);
  const status = me.safe
    ? `Safe${me.place ? ` \u2014 ${ordinal(me.place)} place` : ''} \u2014 watching`
    : (isTurn ? 'Your turn' : `${me.hand.length} card${me.hand.length === 1 ? '' : 's'}`);

  els.me.className = `me${isTurn ? ' turn' : ''}${me.safe ? ' safe' : ''}`;
  els.me.dataset.playerId = me.id;
  els.me.innerHTML = `${avatarHTML({
    id: me.id, name: me.name, isHost: me.isHost, connected: me.connected,
    safe: me.safe, place: me.place, voice: me.voice, cardCount: me.hand.length,
  }, { turn: isTurn })}
    <div class="me-info">
      <div class="me-name">${esc(me.name)} <span class="tag you">You</span>${danger ? ' <span class="tag offline">Danger</span>' : ''}</div>
      <div class="me-status">${status}</div>
    </div>`;
}

function renderPile(state) {
  const g = state.game;
  const n = g.discardCount || 0;
  const label = `${n} card${n === 1 ? '' : 's'} discarded`;
  els.pile.title = label;
  els.pile.setAttribute('aria-label', label);
  els.pile.innerHTML = `<div class="pile-stack" aria-hidden="true"><div class="pile-back b2"></div><div class="pile-back"></div></div>
    <div class="pile-count">${n}</div>`;
}

function layoutHand(count) {
  const cards = els.hand.querySelectorAll('.hand-card');
  const n = count ?? cards.length;
  if (!n || !cards.length) {
    els.hand.style.setProperty('--step', '0px');
    return;
  }
  const cardW = cards[0].offsetWidth || 60;
  const containerW = els.hand.clientWidth || 600;
  const maxTotal = containerW - 10;
  const step = n > 1 ? Math.max(9, Math.min(cardW * 0.46, (maxTotal - cardW) / (n - 1))) : 0;
  els.hand.style.setProperty('--step', `${step}px`);

  const spread = Math.min(3, 34 / Math.max(1, n - 1));
  const mid = (n - 1) / 2;
  cards.forEach((card, i) => {
    const rot = (i - mid) * spread;
    card.style.setProperty('--rot', `${rot.toFixed(2)}deg`);
    // Lift the fan's outer cards slightly so the tilted corners stay inside
    // the hand bar instead of clipping at the bottom edge on short screens.
    card.style.setProperty('--arc', `${(-Math.abs(rot) * 0.8).toFixed(2)}px`);
    card.style.zIndex = String(i + 1);
  });
}

function renderHand(state) {
  const g = state.game;
  const me = g.you;
  const hand = sortHand(me.hand || []);
  const ask = g.pendingAsk;
  const resolving = Boolean(g.resolving);
  const lockedByAsk = Boolean(ask);
  const isMyTurn = g.phase === 'playing' && g.turnPlayerId === me.id && !me.safe;
  const canPlay = isMyTurn && !lockedByAsk && !resolving;
  const leadSuit = g.trick ? g.trick.leadSuit : null;
  const hasLead = Boolean(leadSuit) && hand.some((c) => c.suit === leadSuit);

  const key = [
    g.turnSeq,
    canPlay ? 1 : 0,
    ask ? `${ask.askerId}>${ask.targetId}` : '-',
    resolving ? (g.resolving.kind || 'r') : '-',
    leadSuit || '-',
    hand.map((c) => c.id).join(','),
  ].join('_');
  if (key === app.lastHandKey) return;
  app.lastHandKey = key;

  if (!hand.length) {
    app.selectedCardId = null;
    els.hand.style.setProperty('--step', '0px');
    els.hand.innerHTML = `<div class="hand-empty">${me.safe
      ? `\uD83C\uDF89 You\u2019re <b>SAFE</b>${me.place ? ` \u2014 ${ordinal(me.place)} place` : ''} \u2014 enjoy the show!`
      : 'No cards left.'}</div>`;
    return;
  }

  const cardIsLegal = (card) => canPlay && (!hasLead || card.suit === leadSuit);
  if (app.selectedCardId) {
    const chosen = hand.find((c) => c.id === app.selectedCardId);
    if (!chosen || !cardIsLegal(chosen)) app.selectedCardId = null;
  }

  els.hand.innerHTML = hand.map((card) => {
    const legal = cardIsLegal(card);
    const selected = legal && app.selectedCardId === card.id;
    let reason = '';
    if (me.safe) reason = 'You are safe.';
    else if (lockedByAsk) {
      reason = ask.targetId === me.id
        ? 'Answer the last-card request first.'
        : 'Waiting for the last-card request to be answered.';
    } else if (resolving) reason = 'The trick is settling \u2014 hang on.';
    else if (!isMyTurn) reason = 'Wait for your turn.';
    else if (hasLead && card.suit !== leadSuit) reason = `Follow ${SUIT_NAMES[leadSuit]}.`;
    const label = `${cardLabel(card)}${legal ? '. Swipe up to play.' : ` \u2014 ${reason}`}`;
    return `<button type="button" class="hand-card ${legal ? 'legal' : 'illegal'}${selected ? ' selected' : ''}" draggable="false" data-card-id="${esc(card.id)}" data-legal="${legal ? 'true' : 'false'}"${legal ? '' : ` data-reason="${esc(reason)}"`} aria-label="${esc(label)}" aria-pressed="${selected ? 'true' : 'false'}">${cardSVG(card)}</button>`;
  }).join('');

  layoutHand(hand.length);
}

function updateTurnStatus(state) {
  const g = state.game;
  const me = g.you;
  let text;
  let cls = 'turn-status';

  if (g.phase === 'ended') {
    text = 'Round over';
    cls += ' safe';
  } else if (g.pendingAsk) {
    const ask = g.pendingAsk;
    if (ask.targetId === me.id) {
      text = 'Last-card request \u2014 give it or keep it';
      cls += ' ask-hint';
    } else if (ask.askerId === me.id) {
      text = `Waiting for ${nameOf(ask.targetId)} to answer\u2026`;
      cls += ' ask-hint';
    } else {
      text = `${nameOf(ask.askerId)} asked ${nameOf(ask.targetId)} for their last card\u2026`;
      cls += ' ask-hint';
    }
  } else if (g.resolving) {
    // The final card of a trick stays on show for a beat before the pile is
    // discarded (or picked up after a Faahhhh!).
    if (g.resolving.kind === 'tochoo') {
      text = g.resolving.pickerId
        ? `Faahhhh! ${nameOf(g.resolving.pickerId)} picks up the pile`
        : 'Faahhhh! Pile discarded';
      cls += ' cut-hint';
    } else {
      text = g.resolving.winnerId
        ? `Trick complete \u2014 ${nameOf(g.resolving.winnerId)} takes it`
        : 'Trick complete';
      cls += ' settling';
    }
  } else if (me.safe) {
    text = `You\u2019re SAFE${me.place ? ` \u2014 ${ordinal(me.place)} place` : ''} \u2014 sit back and watch the chaos`;
    cls += ' safe';
  } else if (g.turnPlayerId === me.id && app.selectedCardId
    && me.hand.some((c) => c.id === app.selectedCardId)) {
    text = 'Swipe up to play \u2191';
    cls += ' mine hint';
  } else if (g.turnPlayerId === me.id) {
    text = 'Your turn \u2014 pick a card';
    if (g.trick && g.trick.leadSuit) {
      const suit = g.trick.leadSuit;
      const has = me.hand.some((c) => c.suit === suit);
      if (has) {
        text += ` \u00b7 follow ${SUIT_NAMES[suit]}`;
      } else {
        text += ` \u00b7 void in ${SUIT_NAMES[suit]} \u2014 any card cuts!`;
        cls += ' cut-hint';
      }
    } else if (g.trick && g.trick.isFirstTrick) {
      text += ' \u00b7 you lead the first trick';
    }
    cls += ' mine';
  } else {
    const cur = g.players.find((p) => p.id === g.turnPlayerId);
    text = `${nameOf(g.turnPlayerId)}\u2019s turn${cur && !cur.connected ? ' (offline)' : ''}`;
  }

  els.turnStatus.className = cls;
  els.turnStatus.textContent = text;
}

function renderSkipButton(state) {
  const g = state.game;
  const me = g.you;
  const cur = g.players.find((p) => p.id === g.turnPlayerId);
  const show = Boolean(me.isHost && g.phase === 'playing' && cur && !cur.connected);
  els.btnSkip.classList.toggle('hidden', !show);
  if (show) els.btnSkip.textContent = `Skip ${cur.name} (offline)`;
}

function renderAsk(state) {
  const g = state.game;
  const ask = g && g.phase === 'playing' ? g.pendingAsk : null;
  const me = g && g.you;
  const isTarget = Boolean(ask && me && ask.targetId === me.id);

  els.askOverlay.classList.toggle('hidden', !isTarget);
  if (isTarget) {
    const asker = nameOf(ask.askerId);
    els.askTitle.textContent = `${asker} wants your last card!`;
    els.askSub.innerHTML = `You\u2019re down to your last card. Hand it to <b>${esc(asker)}</b> and you finish <b>SAFE</b> right now \u2014 or keep it and play it yourself on your turn.`;
    const busy = app.askAnswerPending;
    els.askGive.disabled = busy;
    els.askKeep.disabled = busy;
    renderAskCountdown();
  } else if (ask) {
    els.askGive.disabled = false;
    els.askKeep.disabled = false;
  }
  if (!isTarget) app.askAnswerPending = false;

  const targetId = me && g.phase === 'playing' && !ask && !g.resolving ? me.askTargetId : null;
  const canAsk = Boolean(targetId && g.turnPlayerId === me.id && !me.safe);
  els.btnAsk.classList.toggle('hidden', !canAsk);
  if (canAsk) {
    const target = nameOf(targetId);
    els.btnAsk.textContent = `\uD83D\uDC4B Ask ${target}`;
    els.btnAsk.title = `Ask ${target} for their last card`;
    els.btnAsk.setAttribute('aria-label', `Ask ${target} for their last card`);
    els.btnAsk.disabled = Boolean(app.askPending);
  } else if (app.askPending) {
    app.askPending = false;
  }
}

function renderAskCountdown() {
  const s = app.state;
  const g = s && s.game;
  const ask = g && g.phase === 'playing' ? g.pendingAsk : null;
  if (!ask) return;
  const remaining = Math.max(0, ask.deadline - (Date.now() + app.timerOffset));
  const pct = Math.max(0, Math.min(1, remaining / ASK_TIMEOUT_MS));
  els.askCountFill.style.width = `${(pct * 100).toFixed(1)}%`;
  els.askCountFill.classList.toggle('urgent', remaining <= 5000);
  els.askCountText.textContent = remaining > 0
    ? `No answer counts as keeping it \u00b7 ${(remaining / 1000).toFixed(1)}s`
    : 'Time is up\u2026';
}

async function askLastCard() {
  const s = app.state;
  const g = s && s.game;
  if (!g || g.phase !== 'playing' || !g.you || !g.you.askTargetId || g.pendingAsk) return;
  if (app.askPending) return;
  app.askPending = true;
  els.btnAsk.disabled = true;
  Sound.unlock();
  const res = await emitAck('askLastCard', {});
  if (!res.ok) {
    app.askPending = false;
    if (app.state && app.state.game) renderAsk(app.state);
    showToast(res.error || 'Could not ask for that card.', 'warn', 2400);
  }
}

async function respondAsk(give) {
  if (app.askAnswerPending) return;
  const s = app.state;
  if (!s || !s.game || !s.game.pendingAsk) return;
  app.askAnswerPending = true;
  els.askGive.disabled = true;
  els.askKeep.disabled = true;
  Sound.unlock();
  const res = await emitAck('respondAsk', { give: Boolean(give) });
  if (res.ok) {
    closeReactions();
    return;
  }
  app.askAnswerPending = false;
  els.askGive.disabled = false;
  els.askKeep.disabled = false;
  if (app.state && app.state.game && app.state.game.pendingAsk) {
    showToast(res.error || 'Could not send your answer.', 'warn', 2400);
  }
}

function renderTimer() {
  const s = app.state;
  const g = s && s.game;
  if (!g || s.phase !== 'playing' || !g.turnDeadline || !(g.settings.turnTimer > 0)) {
    els.turnTimer.classList.add('hidden');
    return;
  }
  els.turnTimer.classList.remove('hidden');
  const now = Date.now() + app.timerOffset;
  const remaining = Math.max(0, g.turnDeadline - now);
  const total = g.settings.turnTimer * 1000;
  const pct = Math.max(0, Math.min(1, remaining / total));
  els.turnTimerFill.style.width = `${(pct * 100).toFixed(1)}%`;
  els.turnTimerText.textContent = `${(remaining / 1000).toFixed(1)}s`;
  els.turnTimer.classList.toggle('urgent', remaining <= 5000);
  els.turnTimer.classList.toggle('mine', Boolean(g.you && g.turnPlayerId === g.you.id));
}

async function playCard(cardId) {
  const s = app.state;
  if (!s || !s.game || app.playPending) return;
  app.playPending = true;
  Sound.unlock();
  if (navigator.vibrate) { try { navigator.vibrate(12); } catch { /* ignore */ } }
  const turnSeq = s.game.turnSeq;
  const res = await emitAck('playCard', { cardId, turnSeq });
  app.playPending = false;
  if (!res.ok) {
    Sound.play('error');
    showToast(res.error || 'Move rejected.', 'danger', 2600);
    return;
  }
  app.swipe = null;
  setSelectedCard(null);
}

// ------------------------------------------------------------------- events

function cssEscape(value) {
  if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(String(value));
  return String(value).replace(/["\\]/g, '\\$&');
}

function eventClass(type) {
  if (type === 'tochoo' || type === 'moveRejected' || type === 'lastCardAsked') return 'danger';
  if (type === 'playerSafe' || type === 'safeDiscard' || type === 'lastCardGiven') return 'safe';
  if (type === 'gameOver') return 'donkey';
  return '';
}

function onGameEvent(ev) {
  if (!ev || typeof ev !== 'object' || !ev.type) return;

  // The server broadcasts the final state before draining that move's events.
  // Once the Katthe reveal is on screen, the tail of the last trick (safe,
  // Faahhhh!, trick won) must not stamp toasts or banners over the finale.
  if (app.state && app.state.phase === 'ended') return;

  switch (ev.type) {
    case 'cardPlayed':
      Sound.play('card');
      break;

    case 'turnStarted': {
      const myId = app.state && app.state.game && app.state.game.you ? app.state.game.you.id : null;
      if (ev.playerId === myId) {
        Sound.play('turn');
        showBanner('YOUR TURN', 'turn', 900);
      } else {
        Sound.play('turn-soft');
      }
      break;
    }

    case 'autoPlayed': {
      const mine = Boolean(app.state && app.state.game && app.state.game.you && app.state.game.you.id === ev.playerId);
      const label = ev.card ? cardLabel(ev.card) : 'a card';
      showToast(mine
        ? `Time\u2019s up \u2014 auto-played ${label} for you.`
        : `${nameOf(ev.playerId)} ran out of time \u2014 auto-played ${label}.`, 'info', 2600);
      break;
    }

    case 'playerSafe': {
      Sound.play('safe');
      const who = nameOf(ev.playerId);
      const place = ordinal(ev.place);
      showBanner(`${who} IS SAFE!`, 'safe', 1300);
      showToast(place
        ? `${who} is SAFE \u2014 ${place} place! \uD83C\uDF89`
        : `${who} emptied their hand and is SAFE! \uD83C\uDF89`, 'ok');
      break;
    }

    case 'lastCardAsked':
      Sound.play('ask');
      if (!app.state || !app.state.game || !app.state.game.you || ev.targetId !== app.state.game.you.id) {
        showToast(`${nameOf(ev.askerId)} asked ${nameOf(ev.targetId)} for their last card!`, 'info', 2600);
      }
      break;

    case 'lastCardResponse': {
      if (ev.gave && !ev.timedOut) break; // announced by lastCardGiven + playerSafe
      const target = nameOf(ev.targetId);
      if (ev.timedOut) showToast(`${target} didn\u2019t answer \u2014 kept their last card.`, 'info', 2600);
      else showToast(`${target} kept their last card!`, 'info', 2200);
      Sound.play('click');
      break;
    }

    case 'lastCardGiven':
      Sound.play('card');
      showToast(`${nameOf(ev.targetId)} handed their last card to ${nameOf(ev.askerId)}!`, 'info', 2600);
      break;

    case 'lastCardCancelled':
      showToast('The last-card request was cancelled.', 'info', 2200);
      break;

    case 'safeDiscard':
      showToast(`${nameOf(ev.playerId)} is void \u2014 safe discard on the first trick.`, 'info', 2400);
      break;

    case 'trickWon':
      if (ev.winnerId) {
        showToast(`${nameOf(ev.winnerId)} takes the trick \u00b7 ${ev.discarded} card${ev.discarded === 1 ? '' : 's'} discarded.`, 'info', 2300);
      }
      break;

    case 'tochoo': {
      Sound.play('tochoo');
      window.setTimeout(() => Sound.play('pickup'), 260);
      showBanner('FAAHHHH!', 'danger', 1500);
      shakeApp();
      if (ev.pickerId) {
        showToast(`${nameOf(ev.throwerId)} called Faahhhh! \u2014 ${nameOf(ev.pickerId)} picks up ${ev.pickedCount} cards!`, 'danger', 3600);
        flyPileTo(ev.pickerId);
      } else {
        showToast(`${nameOf(ev.throwerId)} called Faahhhh! \u2014 pile discarded.`, 'danger', 3000);
      }
      break;
    }

    case 'playerJoined':
      showToast(`${ev.name || nameOf(ev.playerId)} joined the room.`, 'ok', 2200);
      break;

    case 'playerLeft': {
      const who = ev.name || nameOf(ev.playerId);
      showToast(ev.kicked ? `${who} was removed from the room.` : `${who} left the room.`, 'info', 2200);
      break;
    }

    case 'playerReconnected':
      showToast(`${ev.name || nameOf(ev.playerId)} reconnected.`, 'ok', 2200);
      break;

    default:
      break;
  }

  if (app.logOpen && app.state) renderLog(app.state);
}

function flyPileTo(playerId) {
  let anchor = null;
  try {
    anchor = document.querySelector(`#opponents [data-player-id="${cssEscape(playerId)}"] .avatar`);
    if (!anchor) anchor = document.querySelector(`#me[data-player-id="${cssEscape(playerId)}"] .avatar`);
  } catch { anchor = null; }

  const felt = els.tableFelt.getBoundingClientRect();
  const startX = felt.left + felt.width / 2;
  const startY = felt.top + felt.height * 0.45;
  let endX = window.innerWidth / 2;
  let endY = 54;
  if (anchor) {
    const r = anchor.getBoundingClientRect();
    endX = r.left + r.width / 2;
    endY = r.top + r.height / 2;
  }
  const dx = endX - startX;
  const dy = endY - startY;

  const node = document.createElement('div');
  node.style.cssText = `position:fixed;left:${startX}px;top:${startY}px;width:32px;height:45px;border-radius:5px;background:repeating-linear-gradient(45deg,#8a2432 0 4px,#651823 4px 8px);border:1px solid rgba(232,195,106,.85);box-shadow:0 6px 16px rgba(0,0,0,.5);z-index:220;pointer-events:none;transform:translate(-50%,-50%);`;
  els.floatLayer.appendChild(node);

  try {
    const anim = node.animate([
      { transform: 'translate(-50%,-50%) scale(1) rotate(0deg)', opacity: 1 },
      { transform: `translate(calc(-50% + ${dx * 0.45}px), calc(-50% + ${dy * 0.22 - 44}px)) scale(1.25) rotate(140deg)`, opacity: 1, offset: 0.55 },
      { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(.3) rotate(320deg)`, opacity: 0.15 },
    ], { duration: 720, easing: 'cubic-bezier(.3,.1,.4,1)' });
    anim.onfinish = () => node.remove();
    anim.oncancel = () => node.remove();
  } catch {
    window.setTimeout(() => node.remove(), 500);
  }
}

function onReaction(data) {
  if (!data || typeof data.emoji !== 'string') return;
  let anchor = null;
  try {
    anchor = document.querySelector(`#opponents [data-player-id="${cssEscape(data.playerId)}"] .avatar`);
    if (!anchor) anchor = document.querySelector(`#me[data-player-id="${cssEscape(data.playerId)}"] .avatar`);
  } catch { anchor = null; }

  let x = window.innerWidth / 2;
  let y = window.innerHeight * 0.28;
  if (anchor) {
    const r = anchor.getBoundingClientRect();
    x = r.left + r.width / 2;
    y = r.top;
  }

  const node = document.createElement('div');
  node.className = `float-reaction${data.emoji === 'Hurry up!' ? ' text' : ''}`;
  node.textContent = data.emoji === 'Hurry up!' ? 'Hurry up!' : data.emoji;
  node.style.left = `${x}px`;
  node.style.top = `${y}px`;
  els.floatLayer.appendChild(node);

  const drift = Math.random() * 36 - 18;
  try {
    const anim = node.animate([
      { transform: 'translate(-50%,-50%) scale(.4)', opacity: 0 },
      { transform: 'translate(-50%,-50%) scale(1.15)', opacity: 1, offset: 0.18 },
      { transform: `translate(calc(-50% + ${drift}px), calc(-100% - 46px)) scale(1)`, opacity: 0 },
    ], { duration: 1900, easing: 'cubic-bezier(.2,.8,.3,1)' });
    anim.onfinish = () => node.remove();
    anim.oncancel = () => node.remove();
  } catch {
    window.setTimeout(() => node.remove(), 1600);
  }
}

async function sendReaction(emoji) {
  const now = Date.now();
  if (now < app.reactionCooldown) return;
  app.reactionCooldown = now + 1200;
  Sound.unlock();
  const res = await emitAck('reaction', { emoji });
  if (!res.ok && res.error) showToast(res.error, 'warn', 1600);
}

// ---------------------------------------------------------------- voice packs

function packAudioSrc(url) {
  if (typeof url !== 'string' || !url) return '';
  if (/^(?:https?:)?\/\//i.test(url) || url.startsWith('data:') || url.startsWith('blob:')) return url;
  if (url.startsWith('/') && app.serverUrl) return `${app.serverUrl}${url}`;
  return url;
}

function renderVoicePacks(state) {
  if (!els.voicePacksList) return;
  const packs = Array.isArray(state.voicePacks) ? state.voicePacks : [];
  const key = packs.map((p) => `${p.id}:${p.name}`).join('|');
  if (key === app.packsKey) return;
  app.packsKey = key;
  if (!packs.length) {
    els.voicePacksList.innerHTML = '<div class="voicepacks-empty">No voice packs yet.</div>';
    return;
  }
  els.voicePacksList.innerHTML = packs.map((p) => `
    <button type="button" class="voicepack-btn" role="menuitem" data-pack-id="${esc(p.id)}" title="Play ${esc(p.name)}">
      <span class="voicepack-ico" aria-hidden="true">\uD83D\uDD0A</span>
      <span class="voicepack-name">${esc(p.name)}</span>
    </button>`).join('');
}

function onVoicePack(data) {
  if (!data || !data.pack || typeof data.pack.audioUrl !== 'string') return;
  // Everyone in the room hears the clip; the mute button silences it.
  Sound.playUrl(packAudioSrc(data.pack.audioUrl), { volume: 0.9 });

  let anchor = null;
  try {
    anchor = document.querySelector(`#opponents [data-player-id="${cssEscape(data.playerId)}"] .avatar`);
    if (!anchor) anchor = document.querySelector(`#me[data-player-id="${cssEscape(data.playerId)}"] .avatar`);
  } catch { anchor = null; }
  let x = window.innerWidth / 2;
  let y = window.innerHeight * 0.28;
  if (anchor) {
    const r = anchor.getBoundingClientRect();
    x = r.left + r.width / 2;
    y = r.top;
  }

  const node = document.createElement('div');
  node.className = 'float-reaction text voicepack-float';
  node.textContent = `\uD83D\uDCE3 ${data.pack.name}`;
  node.style.left = `${x}px`;
  node.style.top = `${y}px`;
  els.floatLayer.appendChild(node);

  const drift = Math.random() * 30 - 15;
  try {
    const anim = node.animate([
      { transform: 'translate(-50%,-50%) scale(.7)', opacity: 0 },
      { transform: 'translate(-50%,-50%) scale(1.05)', opacity: 1, offset: 0.18 },
      { transform: `translate(calc(-50% + ${drift}px), calc(-100% - 46px)) scale(1)`, opacity: 0 },
    ], { duration: 1800, easing: 'cubic-bezier(.2,.8,.3,1)' });
    anim.onfinish = () => node.remove();
    anim.oncancel = () => node.remove();
  } catch {
    window.setTimeout(() => node.remove(), 1600);
  }
}

async function sendVoicePack(packId) {
  const now = Date.now();
  if (now < app.packCooldown) return;
  app.packCooldown = now + 900;
  Sound.unlock();
  closeVoicePacks();
  const res = await emitAck('voicePack', { packId });
  if (!res.ok && res.error) showToast(res.error, 'warn', 1600);
}

function setPackMessage(text, kind = '') {
  if (!els.packFormMsg) return;
  els.packFormMsg.textContent = text || '';
  els.packFormMsg.className = `pack-msg${kind ? ` ${kind}` : ''}`;
}

function setPackFormOpen(open) {
  app.packFormOpen = Boolean(open);
  if (!els.packForm) return;
  els.packForm.classList.toggle('hidden', !open);
  if (els.btnPackAdd) {
    els.btnPackAdd.setAttribute('aria-expanded', open ? 'true' : 'false');
    els.btnPackAdd.classList.toggle('active', open);
  }
  if (open) {
    // The key is remembered only after a successful upload on this browser.
    if (!els.packKey.value && app.devKey) els.packKey.value = app.devKey;
    setPackMessage('');
    if (window.matchMedia('(pointer: fine)').matches && els.packName) els.packName.focus();
  }
}

function closeVoicePacks() {
  app.packsOpen = false;
  if (els.voicePacksPanel) els.voicePacksPanel.classList.add('hidden');
  if (els.btnVoicePacks) {
    els.btnVoicePacks.setAttribute('aria-expanded', 'false');
    els.btnVoicePacks.classList.remove('active');
  }
  setPackFormOpen(false);
}

function toggleVoicePacks() {
  if (app.packsOpen) {
    closeVoicePacks();
    return;
  }
  if (!app.state || app.state.phase !== 'playing') return;
  closeReactions();
  app.packsOpen = true;
  els.voicePacksPanel.classList.remove('hidden');
  els.btnVoicePacks.setAttribute('aria-expanded', 'true');
  els.btnVoicePacks.classList.add('active');
  Sound.play('click');
  renderVoicePacks(app.state);
}

async function submitVoicePack(event) {
  event.preventDefault();
  if (app.packSaving) return;
  const name = (els.packName.value || '').trim();
  const file = els.packFile.files && els.packFile.files[0];
  const key = (els.packKey.value || '').trim();
  if (!name) {
    setPackMessage('Give the voice pack a name.', 'err');
    els.packName.focus();
    return;
  }
  if (!file) {
    setPackMessage('Pick an audio clip to upload.', 'err');
    return;
  }
  if (!key) {
    setPackMessage('Enter the developer key.', 'err');
    els.packKey.focus();
    return;
  }
  if (file.size > 1024 * 1024) {
    setPackMessage('Audio clips can be at most 1 MB.', 'err');
    return;
  }

  app.packSaving = true;
  const label = els.btnPackSave.textContent;
  els.btnPackSave.disabled = true;
  els.btnPackSave.textContent = 'Adding\u2026';
  setPackMessage('Uploading\u2026');
  try {
    const base = app.serverUrl || '';
    const res = await fetch(`${base}/api/voice-packs?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'X-Dev-Token': key,
      },
      body: file,
    });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (!res.ok || !data || !data.ok) {
      setPackMessage((data && data.error) || `Could not add the voice pack (${res.status}).`, 'err');
      return;
    }
    app.devKey = key;
    try { localStorage.setItem(DEV_KEY_KEY, key); } catch { /* ignore */ }
    els.packName.value = '';
    els.packFile.value = '';
    app.packsKey = '';
    setPackMessage(`Added \u201C${data.pack.name}\u201D.`, 'ok');
    showToast(`Voice pack \u201C${data.pack.name}\u201D added.`, 'ok', 2000);
  } catch {
    setPackMessage('Could not reach the server. Try again.', 'err');
  } finally {
    app.packSaving = false;
    els.btnPackSave.disabled = false;
    els.btnPackSave.textContent = label;
  }
}

// ---------------------------------------------------------------- event log

function eventText(ev) {
  const n = (id) => nameOf(id);
  switch (ev.type) {
    case 'gameStarted':
      return `Game started \u2014 ${ev.playerCount} players, ${ev.deckCount} deck${ev.deckCount === 1 ? '' : 's'}.`;
    case 'cardPlayed':
      return `${n(ev.playerId)} played ${ev.card ? cardLabel(ev.card) : 'a card'}.`;
    case 'turnStarted':
      return `${n(ev.playerId)}\u2019s turn.`;
    case 'autoPlayed':
      return `${n(ev.playerId)} timed out \u2014 auto-played ${ev.card ? cardLabel(ev.card) : 'a card'}.`;
    case 'playerSafe': {
      const place = ev.place ? ` \u2014 ${ordinal(ev.place)} place` : '';
      return ev.reason === 'gaveLastCard'
        ? `${n(ev.playerId)} gave up their last card \u2014 SAFE${place}!`
        : `${n(ev.playerId)} emptied their hand \u2014 SAFE${place}!`;
    }
    case 'lastCardAsked':
      return `${n(ev.askerId)} asked ${n(ev.targetId)} for their last card.`;
    case 'lastCardResponse':
      if (ev.timedOut) return `${n(ev.targetId)} didn\u2019t answer \u2014 request auto-declined.`;
      return ev.gave
        ? `${n(ev.targetId)} agreed to hand over their last card to ${n(ev.askerId)}.`
        : `${n(ev.targetId)} kept their last card.`;
    case 'lastCardGiven':
      return null; // the playerSafe entry right after this one carries the placement
    case 'lastCardCancelled':
      return 'The last-card request was cancelled.';
    case 'trickWon':
      return ev.winnerId
        ? `${n(ev.winnerId)} won the trick \u2014 ${ev.discarded} card${ev.discarded === 1 ? '' : 's'} discarded.`
        : `Trick finished \u2014 ${ev.discarded} cards discarded.`;
    case 'tochoo':
      return ev.pickerId
        ? `Faahhhh! by ${n(ev.throwerId)} \u2014 ${n(ev.pickerId)} picked up ${ev.pickedCount} cards.`
        : `Faahhhh! by ${n(ev.throwerId)} \u2014 pile discarded.`;
    case 'safeDiscard':
      return `${n(ev.playerId)} discarded off-suit (first-trick safety).`;
    case 'gameOver': {
      const cards = typeof ev.cardCount === 'number'
        ? ` (${ev.cardCount} card${ev.cardCount === 1 ? '' : 's'})`
        : '';
      return `${ev.donkeyId ? n(ev.donkeyId) : 'Someone'} is the KATTHE!${cards}`;
    }
    default:
      return null;
  }
}

function renderLog(state) {
  const g = state && state.game;
  if (!g) return;
  const items = [];
  for (const ev of g.log || []) {
    const text = eventText(ev);
    if (!text) continue;
    let time = '';
    try {
      time = new Date(ev.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch { time = ''; }
    items.push(`<div class="log-item ${eventClass(ev.type)}"><small>${esc(time)}</small>${esc(text)}</div>`);
  }
  els.logList.innerHTML = items.length
    ? items.reverse().join('')
    : '<div class="log-empty">No activity yet.</div>';
}

function toggleLog() {
  const s = app.state;
  if (!s || s.phase === 'lobby') return;
  app.logOpen = !app.logOpen;
  els.logDrawer.classList.toggle('hidden', !app.logOpen);
  if (app.logOpen) renderLog(s);
}

function hideLog() {
  app.logOpen = false;
  els.logDrawer.classList.add('hidden');
}

// -------------------------------------------------------------- donkey view

function spawnConfetti() {
  const emojis = ['\uD83E\uDECF', '\uD83C\uDF89', '\uD83C\uDCCF', '\uD83D\uDE02', '\u2660', '\u2665', '\u2666', '\u2663', '\u2728'];
  const count = window.innerWidth < 700 ? 22 : 36;
  let html = '';
  for (let i = 0; i < count; i += 1) {
    const left = Math.random() * 100;
    const delay = Math.random() * 2.4;
    const dur = 3 + Math.random() * 3.2;
    const drift = Math.random() * 160 - 80;
    const spin = Math.random() > 0.5 ? 720 : -720;
    const size = 14 + Math.random() * 16;
    const emoji = emojis[Math.floor(Math.random() * emojis.length)];
    html += `<span class="confetti" style="left:${left.toFixed(1)}%;font-size:${size.toFixed(0)}px;animation-duration:${dur.toFixed(2)}s;animation-delay:${delay.toFixed(2)}s;--drift:${drift.toFixed(0)}px;--spin:${spin}deg">${emoji}</span>`;
  }
  els.donkeyBurst.innerHTML = html;
}

const DONKEY_ROASTS = [
  (name, cards) => `All those turns and you still couldn\u2019t empty your hand. ${cards} card${cards === 1 ? '' : 's'} of pure regret.`,
  (name, cards) => `You had one job, ${name}: get rid of your cards. Now you\u2019re holding ${cards} and a brand-new nickname.`,
  (name, cards) => `The table thanks ${name} for keeping ${cards} card${cards === 1 ? '' : 's'} warm. Very generous, KATTHE.`,
  (name, cards) => `Somewhere a real donkey just felt a disturbance \u2014 ${cards} card${cards === 1 ? '' : 's'} strong.`,
  (name, cards) => `Not all heroes wear capes. Some just sit there with ${cards} card${cards === 1 ? '' : 's'} and bray.`,
  (name, cards) => `So close, ${name}! Just ${cards} card${cards === 1 ? '' : 's'} away from not being the punchline.`,
  (name, cards) => `Bold strategy, ${name}: hoard ${cards} card${cards === 1 ? '' : 's'} while everyone else escapes.`,
  (name, cards) => `${cards} card${cards === 1 ? '' : 's'} left? Don\u2019t worry, the braying suits you.`,
];

function pickRoast(seed, name, cards) {
  let h = 7;
  for (let i = 0; i < seed.length; i += 1) h = (h * 31 + seed.charCodeAt(i)) % 9967;
  return DONKEY_ROASTS[h % DONKEY_ROASTS.length](name, cards);
}

function renderDonkey(state) {
  const g = state.game;
  const donkeyId = g.donkeyId;
  const donkey = g.players.find((p) => p.id === donkeyId);
  const me = g.you;
  const isHost = Boolean(me && me.isHost);

  if (donkey) {
    const cards = Number.isInteger(donkey.cardCount) ? donkey.cardCount : 0;
    els.donkeyEmoji.textContent = '\uD83E\uDECF';
    // Public roast: the loser's name, exactly how many cards they are still
    // clutching, and a deterministic jab so state refreshes never reshuffle it.
    els.donkeyTitle.innerHTML = `${esc(donkey.name)} is the KATTHE! <span class="donkey-count">(${cards} card${cards === 1 ? '' : 's'})</span>`;
    els.donkeySub.textContent = pickRoast(`${donkey.id}:${g.placements.join(',')}`, donkey.name, cards);
  } else {
    els.donkeyEmoji.textContent = '\uD83C\uDF89';
    els.donkeyTitle.textContent = 'Everyone escaped!';
    els.donkeySub.textContent = 'Nobody was left holding cards. Rare and glorious.';
  }

  // Placements: 1st, 2nd, 3rd... in the order players went safe, KATTHE last.
  const chips = g.players
    .filter((p) => Number.isInteger(p.place) && p.id !== donkeyId)
    .sort((a, b) => a.place - b.place)
    .map((p) => `<span class="escape-chip place-chip${p.place === 1 ? ' winner' : ''}${p.id === (me && me.id) ? ' mine' : ''}"><b class="place-pos">${ordinal(p.place)}</b>${esc(p.name)}${p.place === 1 ? ' \uD83C\uDFC6' : ''}</span>`);
  if (donkey) {
    const cards = Number.isInteger(donkey.cardCount) ? donkey.cardCount : 0;
    chips.push(`<span class="escape-chip donkey"><b class="place-pos">KATTHE</b>${esc(donkey.name)} \u00b7 ${cards} card${cards === 1 ? '' : 's'}</span>`);
  }
  els.donkeyEscaped.innerHTML = chips.join('');

  els.btnRematch.classList.toggle('hidden', !isHost);
  els.btnToLobby.classList.toggle('hidden', !isHost);
  els.btnDonkeyLeave.classList.remove('hidden');

  if (!isHost) {
    els.donkeyWait.classList.remove('hidden');
    els.donkeyWait.textContent = 'Waiting for the host to start a rematch\u2026';
  } else if (g.players.length < state.minPlayers) {
    els.btnRematch.disabled = true;
    els.donkeyWait.classList.remove('hidden');
    els.donkeyWait.textContent = `At least ${state.minPlayers} players are needed for a rematch.`;
  } else {
    els.btnRematch.disabled = false;
    els.donkeyWait.classList.add('hidden');
    els.donkeyWait.textContent = '';
  }
}

// ----------------------------------------------------------------- bindings

function renderReactionBar() {
  els.reactionsBar.innerHTML = REACTIONS.map((r) => {
    if (r === 'Hurry up!') {
      return '<button class="reaction-btn text" type="button" role="menuitem" data-reaction="Hurry up!" aria-label="Hurry up!">\u23F0<span class="long">Hurry up!</span></button>';
    }
    return `<button class="reaction-btn" type="button" role="menuitem" data-reaction="${r}" aria-label="React ${r}">${r}</button>`;
  }).join('');
}

function closeReactions() {
  app.reactionsOpen = false;
  if (els.reactionsBar) els.reactionsBar.classList.add('hidden');
  if (els.btnReactions) {
    els.btnReactions.setAttribute('aria-expanded', 'false');
    els.btnReactions.classList.remove('active');
  }
}

function toggleReactions() {
  if (app.reactionsOpen) {
    closeReactions();
    return;
  }
  if (!app.state || app.state.phase !== 'playing') return;
  closeVoicePacks();
  app.reactionsOpen = true;
  els.reactionsBar.classList.remove('hidden');
  els.btnReactions.setAttribute('aria-expanded', 'true');
  els.btnReactions.classList.add('active');
  Sound.play('click');
}

function renderSoundButton() {
  els.btnSound.textContent = Sound.muted ? '\uD83D\uDD07' : '\uD83D\uDD0A';
  els.btnSound.title = Sound.muted ? 'Unmute sound' : 'Mute sound';
  els.btnSound.setAttribute('aria-label', Sound.muted ? 'Unmute sound' : 'Mute sound');
}

// ---------------------------------------------------------------- voice chat

function renderVoiceButton() {
  if (!els.btnVoice) return;
  const on = voice.joined;
  const busy = voice.starting;
  els.btnVoice.classList.toggle('voice-on', on);
  els.btnVoice.classList.toggle('voice-busy', busy);
  els.btnVoice.setAttribute('aria-pressed', on ? 'true' : 'false');
  const label = on ? 'Leave voice chat' : (busy ? 'Starting voice chat\u2026' : 'Join voice chat');
  els.btnVoice.title = label;
  els.btnVoice.setAttribute('aria-label', label);
}

function syncVoice(state) {
  if (!voice.joined) {
    if (voice.peers.size) voice.sync(state);
    return;
  }
  // A rejoin/reconnect resets voice on the server; claim the mic seat again.
  if (state && state.you && !state.you.voice) announceVoice();
  voice.sync(state);
}

async function announceVoice() {
  if (app.voiceAnnouncing || !voice.joined) return;
  if (!app.socket || !app.socket.connected || !app.state) return;
  app.voiceAnnouncing = true;
  try {
    await emitAck('voiceJoin', {});
  } finally {
    app.voiceAnnouncing = false;
  }
  if (app.state) voice.sync(app.state);
}

async function toggleVoice() {
  if (voice.starting) return;
  if (voice.joined) {
    voice.leave();
    showToast('Voice chat off.', 'info', 1600);
    if (app.socket && app.socket.connected) emitAck('voiceLeave', {});
    return;
  }
  const s = app.state;
  if (!s || !s.you) {
    showToast('Join a room before starting voice chat.', 'warn', 2200);
    return;
  }
  if (!voice.supported) {
    showToast('Voice chat is not supported in this browser.', 'warn', 2800);
    return;
  }
  if (!window.isSecureContext) {
    showToast('Voice chat needs HTTPS (or localhost).', 'warn', 2800);
    return;
  }
  Sound.unlock();
  const joined = await voice.join();
  if (!joined.ok) {
    showToast(joined.error || 'Could not start voice chat.', 'warn', 2800);
    return;
  }
  voice.unlock();
  const res = await emitAck('voiceJoin', {});
  if (!res.ok) {
    voice.leave();
    showToast(res.error || 'Could not join voice chat.', 'warn', 2600);
    return;
  }
  if (app.state) voice.sync(app.state);
  showToast('Voice chat on \u2014 your mic is live.', 'ok', 1900);
}

function renderHeroCards() {
  const cards = [
    { id: 'hero-a', suit: 'S', rank: 'A' },
    { id: 'hero-k', suit: 'H', rank: 'K' },
    { id: 'hero-q', suit: 'D', rank: 'Q' },
  ];
  els.heroCards.innerHTML = cards.map((c) => `<div class="hero-card">${cardSVG(c)}</div>`).join('');
}

// ------------------------------------------------------------ hand gestures

function setSelectedCard(cardId) {
  app.selectedCardId = cardId || null;
  els.hand.querySelectorAll('.hand-card').forEach((node) => {
    const on = Boolean(cardId) && node.dataset.cardId === cardId;
    node.classList.toggle('selected', on);
    node.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (!on) {
      node.classList.remove('dragging', 'dragging-ready');
      node.style.removeProperty('--lift');
    }
  });
  if (app.state) updateTurnStatus(app.state);
}

function resetSwipeCard(node) {
  if (!node) return;
  node.classList.remove('dragging', 'dragging-ready');
  node.style.removeProperty('--lift');
}

function cardSwipeThreshold(node) {
  return Math.max(26, (node.offsetHeight || 70) * 0.4);
}

function showIllegalCard(btn) {
  Sound.play('error');
  showToast(btn.dataset.reason || 'That card is locked right now.', 'warn', 1900);
}

function activateCard(btn) {
  if (!btn || app.playPending) return;
  const now = performance.now();
  if (now - app.lastCardActivate < 140) return;
  app.lastCardActivate = now;

  if (btn.dataset.legal !== 'true') {
    showIllegalCard(btn);
    return;
  }
  const id = btn.dataset.cardId;
  if (app.selectedCardId === id) {
    playCard(id);
  } else {
    Sound.play('click');
    setSelectedCard(id);
  }
}

function onHandPointerDown(e) {
  if (app.swipe || app.playPending) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const card = e.target.closest('.hand-card');
  if (!card || !app.state || !app.state.game || app.state.phase !== 'playing') return;

  const legal = card.dataset.legal === 'true';
  app.swipe = {
    pointerId: e.pointerId,
    card,
    cardId: card.dataset.cardId,
    legal,
    startX: e.clientX,
    startY: e.clientY,
    threshold: legal ? cardSwipeThreshold(card) : 0,
    dragging: false,
  };
  try { card.setPointerCapture(e.pointerId); } catch { /* ignore */ }
}

function onHandPointerMove(e) {
  const sw = app.swipe;
  if (!sw || sw.pointerId !== e.pointerId) return;
  if (!sw.card.isConnected) {
    app.swipe = null;
    return;
  }
  if (!sw.legal) return;

  const dx = e.clientX - sw.startX;
  const dy = e.clientY - sw.startY;

  if (!sw.dragging) {
    // Only a mostly-vertical upward drag becomes a swipe.
    if (dy < -5 && Math.abs(dy) > Math.abs(dx) * 0.7) {
      sw.dragging = true;
      if (app.selectedCardId !== sw.cardId) setSelectedCard(sw.cardId);
      sw.card.classList.add('dragging');
    } else {
      return;
    }
  }

  const maxUp = Math.max(sw.threshold * 2.2, 90);
  const lift = Math.max(-maxUp, Math.min(0, dy));
  sw.card.style.setProperty('--lift', `${lift}px`);
  sw.card.classList.toggle('dragging-ready', dy <= -sw.threshold);
}

function onHandPointerEnd(e, cancelled) {
  const sw = app.swipe;
  if (!sw || sw.pointerId !== e.pointerId) return;
  app.swipe = null;

  const { card, cardId, legal } = sw;
  try { card.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  if (!card.isConnected) return;
  resetSwipeCard(card);

  if (cancelled) {
    if (app.state) updateTurnStatus(app.state);
    return;
  }

  const dx = e.clientX - sw.startX;
  const dy = e.clientY - sw.startY;
  const isTap = Math.abs(dx) < 12 && Math.abs(dy) < 12;

  if (isTap) {
    activateCard(card);
    return;
  }

  if (sw.dragging && dy <= -sw.threshold) {
    if (app.selectedCardId !== cardId) setSelectedCard(cardId);
    playCard(cardId);
    return;
  }

  // Partial upward drag: keep the card selected and let the user finish.
  if (sw.dragging) {
    if (app.selectedCardId !== cardId) setSelectedCard(cardId);
    else if (app.state) updateTurnStatus(app.state);
  }
}

function bindGame() {
  els.hand.addEventListener('pointerdown', onHandPointerDown);
  els.hand.addEventListener('pointermove', onHandPointerMove);
  els.hand.addEventListener('pointerup', (e) => onHandPointerEnd(e, false));
  els.hand.addEventListener('pointercancel', (e) => onHandPointerEnd(e, true));
  els.hand.addEventListener('lostpointercapture', (e) => onHandPointerEnd(e, true));

  // Keyboard + assistive tech activation (pointer taps are handled above).
  els.hand.addEventListener('keydown', (e) => {
    const btn = e.target.closest('.hand-card');
    if (!btn) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const cards = [...els.hand.querySelectorAll('.hand-card')];
      const i = cards.indexOf(btn);
      const next = cards[i + (e.key === 'ArrowRight' ? 1 : -1)];
      if (next) {
        e.preventDefault();
        next.focus();
      }
      return;
    }
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    activateCard(btn);
  });
  els.hand.addEventListener('click', (e) => {
    const btn = e.target.closest('.hand-card');
    if (!btn || e.detail !== 0) return;
    activateCard(btn);
  });

  els.btnAsk.addEventListener('click', askLastCard);
  els.askGive.addEventListener('click', () => respondAsk(true));
  els.askKeep.addEventListener('click', () => respondAsk(false));

  els.btnSkip.addEventListener('click', async () => {
    if (!app.state || !app.state.you || !app.state.you.isHost) return;
    const res = await emitAck('skipOffline', {});
    if (!res.ok) showToast(res.error || 'Could not skip that turn.', 'warn');
  });

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (app.state && app.state.phase === 'playing') layoutHand();
    }, 120);
  });
}

function bindDonkey() {
  els.btnRematch.addEventListener('click', async () => {
    Sound.unlock();
    els.btnRematch.disabled = true;
    const res = await emitAck('rematch', {});
    if (!res.ok) {
      els.btnRematch.disabled = false;
      showToast(res.error || 'Could not start a rematch.', 'warn');
    }
  });

  els.btnToLobby.addEventListener('click', async () => {
    const res = await emitAck('toLobby', {});
    if (!res.ok) showToast(res.error || 'Could not return to the lobby.', 'warn');
  });

  els.btnDonkeyLeave.addEventListener('click', leaveRoom);
}

async function leaveRoom() {
  const s = app.state;
  if (s && s.phase === 'playing') {
    const ok = window.confirm('Leave the game? Your seat will be abandoned and your cards discarded.');
    if (!ok) return;
  }
  const wasInRoom = Boolean(s || app.session);
  if (wasInRoom && app.socket && app.socket.connected) {
    await emitAck('leaveRoom', {});
  }
  clearSession();
  showHome();
  if (wasInRoom) showToast('You left the room.', 'info', 1800);
}

function bindGlobal() {
  els.btnLeave.addEventListener('click', leaveRoom);

  els.btnSound.addEventListener('click', () => {
    Sound.unlock();
    const muted = Sound.toggle();
    renderSoundButton();
    if (!muted) Sound.play('click');
    showToast(muted ? 'Sound muted.' : 'Sound on.', 'info', 1400);
  });

  els.btnLog.addEventListener('click', toggleLog);
  els.btnLogClose.addEventListener('click', hideLog);
  els.btnVoice.addEventListener('click', toggleVoice);

  els.btnReactions.addEventListener('click', toggleReactions);
  els.reactionsBar.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-reaction]');
    if (!btn) return;
    sendReaction(btn.dataset.reaction);
    closeReactions();
  });

  els.btnVoicePacks.addEventListener('click', toggleVoicePacks);
  els.voicePacksPanel.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pack-id]');
    if (!btn) return;
    sendVoicePack(btn.dataset.packId);
  });
  els.btnPackAdd.addEventListener('click', () => setPackFormOpen(!app.packFormOpen));
  els.packForm.addEventListener('submit', submitVoicePack);

  document.addEventListener('pointerdown', () => { Sound.unlock(); voice.unlock(); }, { once: true });
  document.addEventListener('pointerdown', () => voice.unlock());
  document.addEventListener('keydown', () => voice.unlock());
  window.addEventListener('pagehide', () => voice.leave());
  document.addEventListener('pointerdown', (e) => {
    if ((app.reactionsOpen || app.packsOpen) && !e.target.closest('.reactions')) {
      closeReactions();
      closeVoicePacks();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (app.logOpen) hideLog();
    if (app.reactionsOpen) closeReactions();
    if (app.packsOpen) closeVoicePacks();
    if (app.selectedCardId) setSelectedCard(null);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (app.state && app.socket && app.socket.connected) {
      emitAck('requestState', {});
    }
  });

  // rotation / window resize: the compact-vs-ring layout and the hand spread
  // both depend on the viewport, so recompute them from the current state.
  let resizeRaf = 0;
  window.addEventListener('resize', () => {
    if (resizeRaf) window.cancelAnimationFrame(resizeRaf);
    resizeRaf = window.requestAnimationFrame(() => {
      resizeRaf = 0;
      if (!app.state || app.state.phase !== 'playing') return;
      app.lastOpponentsKey = '';
      renderOpponents(app.state);
      layoutHand();
    });
  });
}

function init() {
  renderReactionBar();
  renderSoundButton();
  renderVoiceButton();
  renderHeroCards();
  try {
    const savedDev = localStorage.getItem(DEV_KEY_KEY);
    if (savedDev) app.devKey = savedDev;
  } catch { /* ignore */ }

  bindHome();
  bindLobby();
  bindGame();
  bindDonkey();
  bindGlobal();

  connectSocket();
  window.setInterval(() => {
    renderTimer();
    renderAskCountdown();
  }, 100);

  // remember the display name between visits (and migrate the old key)
  try {
    const savedName = localStorage.getItem(NAME_KEY) || localStorage.getItem(LEGACY_NAME_KEY);
    if (savedName) {
      els.inputName.value = savedName.slice(0, 18);
      if (!localStorage.getItem(NAME_KEY)) {
        localStorage.setItem(NAME_KEY, savedName);
        localStorage.removeItem(LEGACY_NAME_KEY);
      }
    }
  } catch { /* ignore */ }

  const params = new URLSearchParams(window.location.search);
  const room = (params.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
  if (room) {
    els.inputCode.value = room;
    if (window.matchMedia('(pointer: fine)').matches) els.inputName.focus();
  } else if (!els.inputName.value && window.matchMedia('(pointer: fine)').matches) {
    els.inputName.focus();
  }
}

init();





