# 🫏 Katthe — The Card Game

A real-time multiplayer web version of **Katthe** (also known as **Bhabhi**, **Gadha** or **Lodam**), the classic Indian shedding card game. Built with Node.js, Express, Socket.io and a dependency-free vanilla JS frontend styled like a felt-green card table.

Play with friends on the same Wi-Fi, or put it online so anyone can join from any network with a 5-character room code. Every player who goes safe earns a placement (1st, 2nd, 3rd…), the last one holding cards gets roasted as the **KATTHE** 🫏, the table can even hop on an optional **voice chat**, and the developer can add **voice packs** (soundboard clips) the whole room can trigger.

**Play online:** **https://katthe-server.onrender.com** — a single Render service serves the game, realtime server and voice chat. It runs on Render's free plan, so the first load after a quiet spell can take 30–60 seconds while the instance wakes; the page retries automatically.

---

## Quick start

**Requirements:** Node.js 18 or newer (tested on Node 26).

```bash
npm install
npm start
```

Open **http://localhost:3000** — the server also prints LAN URLs, e.g.

```
🫏  KATTHE server is running
Local:    http://localhost:3000
Network:  http://192.168.1.24:3000
```

### Play with friends on the same Wi-Fi

1. Make sure everyone is on the same Wi-Fi network.
2. Run `npm start` on the host computer. If Windows/macOS asks about the firewall, allow Node.js on **private networks**.
3. Share one of the **Network** links (e.g. `http://192.168.1.24:3000`) with your friends.
4. One player enters a display name and taps **Create Room**, then shares the 5-character room code (or taps **Copy invite link**).
5. Everyone else opens the link, types a name, enters the code and taps **Join Room**.
6. Once at least 2 players are seated, the host taps **Start Game**.

> There is no hard player limit. The game is landscape-first: on a phone held upright, a "Rotate your device" prompt appears until you turn it sideways.

### Play online from any network

Deploy the frontend on **Vercel** and the realtime Socket.io server on **Render** (free plan works) — see [Deploying online](#deploying-online). The client connects to the server origin configured through `SOCKET_URL`.

### Scripts

| Command | What it does |
| --- | --- |
| `npm start` | Start the production server (`node server/index.js`) |
| `npm run dev` | Start with `node --watch` (auto-restart on server file changes) |
| `npm run build` | Regenerate `public/config.js` from `SOCKET_URL` (and optional `ICE_SERVERS`); run automatically by Vercel |
| `npm test` | Run the full test suite (engine + real socket end-to-end tests) |

### Configuration

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Port the HTTP + WebSocket server listens on |
| `CORS_ORIGIN` | *(any origin)* | Comma-separated allowlist of browser origins for Socket.io, e.g. `https://katthe.vercel.app,http://localhost:3000`. Use `*` or leave empty to reflect any origin. |
| `SOCKET_URL` | *(same origin)* | **Build-time for the frontend.** Origin of the realtime server written into `public/config.js`, e.g. `https://katthe-server.onrender.com`. |
| `ICE_SERVERS` | *(public STUN)* | **Build-time for the frontend.** Optional JSON array of WebRTC `RTCIceServer` objects for voice chat, e.g. `[{"urls":"stun:stun.example.com:3478"},{"urls":"turn:turn.example.com:3478","username":"u","credential":"p"}]`. Written into `public/config.js`. |
| `PUBLIC_URL` | *(none)* | Optional URL printed in the server startup banner (Render sets `RENDER_EXTERNAL_URL` automatically). |
| `DEV_TOKEN` | *(unset)* | **Developer secret for adding voice packs.** Only a request carrying this value in the `X-Dev-Token` header may `POST /api/voice-packs`. When unset, adding packs is disabled (players can still use the bundled/added ones). |
| `VOICE_PACKS_DIR` | `data/voice-packs` | Where uploaded voice packs (audio + `packs.json`) are stored at runtime. On ephemeral hosts like Render's free plan, uploads survive until the next deploy/restart — commit clips to `voice-packs/` to make them permanent. |
| `KATTHE_TRICK_REVEAL_MS` | `1300` | How long a finished trick stays visible to everyone before it is discarded/picked up (normal trick). |
| `KATTHE_TOCHOO_REVEAL_MS` | `1600` | Same reveal beat for a Faahhhh! (cut) trick before the picker collects the pile. |

```bash
PORT=8080 npm start                                    # macOS / Linux
$env:PORT=8080; npm start                              # PowerShell
$env:SOCKET_URL='https://katthe-server.onrender.com'; npm run build
$env:ICE_SERVERS='[{"urls":"turn:turn.example.com:3478","username":"u","credential":"p"}]'; npm run build
```

A `GET /healthz` endpoint reports `{ ok, rooms, uptime }` for uptime checks.

You can also point a browser tab at a different realtime server without rebuilding: `https://your-app.vercel.app/?server=https://katthe-server.onrender.com` (remembered in that browser's `localStorage`; use `?server=` to clear it).

---

## How to play

Katthe is a shedding game for 2 or more players. The goal is simple: **get rid of your cards. The last player still holding cards is the KATTHE.** 🫏

1. **The deal.** Every card in the shoe is dealt out. The player holding the **Ace of Spades** opens the game by playing it automatically — the first card on the table is always the Ace of Spades (with multiple decks, the first deck's Ace of Spades opens; other Aces are ordinary cards).
2. **Follow suit.** The leader plays any card, setting the leading suit. Each following player **must play a card of the leading suit if they hold one**.
3. **Normal trick.** When every active player has played one card, the trick is over. The highest card of the leading suit wins; ties (multi-deck) go to the first one played. Every card — including the final card of the trick — then stays face-up on the table for a short beat so everyone can see how it went, before the trick is discarded and the winner leads the next one.
4. **Faahhhh! (a cut).** If a player cannot follow suit and plays a card of another suit, they call **Faahhhh!**. The trick ends immediately and the holder of the highest card of the leading suit on the table (the *picker*) must **pick up every card on the table**. The cutting card (and the rest of the trick) stays visible for that same beat before the pile is picked up — the centre announces who takes it, then the picker adds the cards to their hand. By default the picker then leads the next trick; the host can choose *Thrower (classic)* instead so the player who cut leads next.
5. **Going safe — and your placement.** A player who empties their hand becomes **SAFE**, leaves the rotation, and watches the rest. The first player to finish takes **1st place**, the next **2nd**, then **3rd**, and so on. If several players empty their hands in the same trick, the one who played their last card earlier places higher. Their avatar shows the placement instead of a card count.
6. **Ask for the last card.** On your turn, if the **next player still in the game** has exactly **one card** left, an **Ask *name*** button appears next to the reactions. They choose:
   - **Give it — I'm safe!** The card goes into your hand, they are instantly **SAFE** with the next placement, and you keep your turn.
   - **Keep it & play.** Nothing moves; they keep their card and play it normally on their turn.

   They have **15 seconds** to answer — no answer counts as keeping the card. You can ask only **once per turn**, the turn clock pauses while they decide, and the request is cancelled if either of you leaves.
7. **The Katthe.** The last player left holding cards when everyone else has gone safe is crowned the **KATTHE** 🫏. The final screen roasts them by name with exactly how many cards they were still holding (e.g. *"Vikki is the KATTHE! (4 cards)"*) and lists everyone's placements — 1st, 2nd, 3rd… with the Katthe last. The host can then start a rematch or return everyone to the lobby.

### Card strength

`2` (low) → `3 4 5 6 7 8 9 10 J Q K A` (high). Your hand is sorted and displayed with legal cards bright and illegal cards dimmed (tap an illegal card to see why it is locked).

### Swipe up to play

The hand is built for touch:

- **Tap a legal card** to lift and select it. The status pill switches to **"Swipe up to play ↑"**.
- **Swipe up** on the selected card (or directly on any legal card) past about 40% of its height to send it. A green ring means "release to play".
- Not enough of a swipe? The card settles back, still selected, so you can try again.
- **Tap the selected card a second time**, drag up with a mouse, or press **Enter / Space** while it is focused as keyboard/desktop fallbacks.
- Tap an illegal card to see why it is locked (for example, "Follow Hearts.").

### First-trick safety

By default the first trick is **safe**: players who cannot follow suit simply discard off-suit instead of calling Faahhhh!, so nobody picks up the whole first trick. The host can turn this off in the lobby to apply the normal Faahhhh! penalty from the very first card.

### Table settings (host only)

| Setting | Options | Notes |
| --- | --- | --- |
| **Turn timer** | Off · 15s · 30s | When it expires the server auto-plays a random legal card for the player. A progress bar shows the remaining time. |
| **First-trick safety** | On · Off | On = no Faahhhh! penalty on the first trick. |
| **Decks** | Auto · 1–6 | Auto scales as `Math.ceil(playerCount / 6)` — 1–6 players get 1 deck, 7–12 get 2, and so on, so every player always receives a hand. |
| **Faahhhh! leader** | Picker (spec) · Thrower (classic) | *Picker*: the player who picks up the pile leads next (default). *Thrower*: the player who cut leads next. |

If a few players sit out or go AFK, the host also sees a **Skip offline turn** button in the game that auto-plays for a disconnected player.

### Reactions

During a game, the reaction tray is tucked behind a single smiley button in the status row, keeping the table uncluttered. Tap it to send 😅 😭 🔥 🫏 😂 or **"Hurry up!"** to the whole table. Reactions float up from the sender's avatar and are rate-limited. The tray closes on its own after sending or when you tap elsewhere.

### Audio

All interface sounds are synthesised in the browser with WebAudio (no downloads), except the **Faahhhh!** moment, which layers the bundled sample `public/audio/fahh.mp3` over the synthesised "fah" tone. The first tap unlocks audio; the 🔊 button mutes/unmutes everything (including the sample and voice packs).

### Voice packs (soundboard)

Directly **below the 😀 reactions button** is a **📣 voice-pack button**. During a game, tap it to open the pack tray and trigger a clip for the whole room: everyone hears the audio, and a floating `📣 Pack name` chip rises from your avatar so the table knows who sent it.

- **Built-in packs** ship in `voice-packs/` — *Sad Trombone* and *Drumroll* (generated by `scripts/make-seed-packs.js`). They live in the repo, so they are never lost on redeploy.
- **Only the developer can add a pack.** Inside the tray, a small **＋ Add** toggle reveals a form for a **name** (up to 28 characters), an **audio file** (MP3, WAV, OGG, M4A, WebM, FLAC or AAC, up to 1 MB; the type is verified from the file's bytes, not its name) and the **developer key**. The server accepts an upload only when `DEV_TOKEN` is configured and the key matches it (sent as `X-Dev-Token`); wrong or missing keys get `403`, repeated guesses are locked out per IP, and without `DEV_TOKEN` uploads return `503`. The browser remembers a correct key in `localStorage` after a successful upload so the next pack is one step shorter.
- **Name and audio are stored together** by the server: the seeded manifest plus uploaded clips under `data/voice-packs/` (or `VOICE_PACKS_DIR`) with a `packs.json` manifest, and are served back as a catalog on room state and at `GET /api/voice-packs`. Audio is served from `GET /voice-packs/:id/audio`. On Render's free plan the local disk is ephemeral, so packs uploaded through the live site last until the next deploy/restart — commit a clip + manifest entry under `voice-packs/` to keep it forever.
- **Players cannot add packs**, only play them — the check is enforced on the server, not just hidden in the UI. Packs can be triggered while a game is in progress (not in the lobby) and are rate-limited per player.
- The tray closes as soon as you send a pack; playback honours the global 🔊 mute.

### Voice chat

Tap the **🎤** button in the top bar to start voice chat with everyone else in the room who has also joined. Tap it again to leave (releases the microphone and disconnects peers).

- **Peer-to-peer WebRTC audio mesh** — the game server only tracks who is in voice and relays tiny signalling messages (offers, answers, ICE candidates) between voice-enabled seats; audio never passes through the server.
- Avatars and the lobby show a small mic badge/`🎤 Voice` tag while a player is in voice. `Voice chat on` is persisted per tab and re-announced after a reconnect.
- **Requires HTTPS or `localhost`** (browsers only expose the microphone in a secure context) and microphone permission. On a plain-HTTP LAN address the mic button explains what's missing.
- Uses public **STUN** servers by default so most home/mobile networks connect directly. Symmetric NATs or strict corporate firewalls may need a **TURN** relay — pass your own list with `ICE_SERVERS` (see [Configuration](#configuration)); `vercel.json` already allows `microphone=(self)` on the deployed frontend.
- Voice chat is independent of the game: you can talk in the lobby, while playing, and on the Katthe screen, and joining/leaving voice never affects turns or seating.

### Reconnecting

Your seat is tied to a secret session token kept in the browser's `localStorage` (saved under `katthe.session.v1`; legacy keys from the previous name are migrated automatically).

- Refresh the page, lose Wi-Fi or lock your phone — when you come back, the browser automatically **rejoins your exact seat and hand**. If it was your turn, the timer keeps running.
- Opening the same room in a second tab/window takes over the seat from the older tab and shows it a "seat opened elsewhere" notice; the old tab can no longer act.
- Disconnected players stay seated as *offline* until they return. Rooms with nobody connected are cleaned up after 15 minutes of emptiness.
- If the host leaves the lobby, host passes to the next connected player; if everyone else was offline, the first player to rejoin claims host.

---

## Project structure

```
.
├── package.json
├── vercel.json           Vercel static frontend config (builds public/config.js)
├── render.yaml           Render blueprint for the realtime Node server
├── scripts/
│   ├── build-config.js   Writes public/config.js from SOCKET_URL + optional ICE_SERVERS
│   └── make-seed-packs.js  Synthesises the bundled voice-pack clips and manifest
├── voice-packs/          Built-in voice packs committed to the repo (packs.json + audio)
├── server/
│   ├── index.js          Express + Socket.io wiring, auth binding, CORS, rate limits, voice relay, voice-pack API
│   ├── roomManager.js    Rooms, seats, host, lobby lifecycle, turn/ask/resolve timers, broadcasts
│   ├── gameEngine.js     Pure rules engine: deal, turns, validation, Faahhhh!, placements, safe, ask, trick reveal pause
│   ├── voicePacks.js     Developer-gated voice-pack store (seed + runtime uploads, audio sniffing, limits)
│   ├── deck.js           Deck building, crypto shuffle, sort, deck scaling
│   ├── constants.js      Suits, ranks, reactions, defaults
│   └── util.js           Name/code sanitising and validation helpers
├── public/
│   ├── index.html        Single-page app shell (home, lobby, game table, last-card dialog, Katthe screen)
│   ├── config.js         Runtime server URL + optional ICE servers (generated by npm run build on Vercel)
│   ├── manifest.webmanifest  Installable web-app manifest (landscape, fullscreen)
│   ├── icon.svg          App icon / favicon
│   ├── audio/fahh.mp3    Faahhhh! sample layered over the synth sound
│   ├── css/style.css     Felt-green table, cards, swipe states, ask dialog, placements, landscape layout
│   └── js/
│       ├── main.js       Client state, socket events, rendering, swipe, reactions, voice packs, log, timers, ask UI
│       ├── cards.js      SVG playing-card renderer (pips + face cards) and sorting
│       ├── sound.js      Tiny WebAudio synthesizer + sample/URL playback (mute persisted)
│       ├── voice.js      WebRTC voice mesh (mic capture, peer offers/answers/ICE, remote audio)
│       └── vendor/socket.io.esm.min.js  Bundled Socket.io client (works on static hosts)
└── tests/
    ├── engine.test.js    Unit tests for the rules engine (incl. the trick reveal pause)
    └── socket.test.js    Real Socket.io end-to-end tests (game flow, reveal broadcasts, voice chat, voice packs)
```

### Design notes

- **Server-authoritative.** The browser is only a renderer. Shuffling uses `crypto.randomInt` (Fisher–Yates), all deals, turns, legality checks, Faahhhh! resolution, safe players and Katthe crowning happen on the server.
- **Fixed opening.** `GameEngine.start()` finds the holder of the deck's canonical Ace of Spades (`S-A-0`) and plays it automatically before the first state broadcast, so every game literally begins with the Ace of Spades on the table and the next seat to act. Multi-deck games use the first deck's Ace; other Aces of Spades are normal cards.
- **Hidden information.** Each client receives a **personalised** state: only `game.you.hand` for its own seat; every other player is just a name, seat, `cardCount`, safe/offline flags. Tokens are never sent to anyone else.
- **Strict move validation.** A move must come from the bound socket, during an active game, from the current player, with the latest `turnSeq`, using a card actually in hand, and following the led suit when able. Out-of-turn moves, stale/tampered payloads, duplicate moves and off-suit cuts when holding the led suit are rejected with a readable reason.
- **Socket binding.** Every action is checked against the seat's `token` **and** current `socketId`, so a replaced or stale socket cannot act.
- **Swipe-first hand.** Pointer events on the hand select a legal card on tap and send it when dragged upward past a height-relative threshold. Illegal cards stay dimmed and explain themselves. A dedicated hint sits in the turn-status pill instead of adding another HUD bar.
- **Mobile-first HUD.** The reaction bar is collapsed behind one smiley button, the table keeps a single compact lead/trick pill, and the discard pile shows just its count. Touch targets grow on coarse pointers, safe-area insets are respected, and the app advertises itself as a fullscreen landscape web app.
- **Responsive table.** Up to 7 players sit around the felt in an arc; with **8 or more players** — and on any short landscape screen such as a phone — the opponents collapse into a compact strip at the top so the trick area never collides with them. On short screens the cards tighten slightly and the layout re-flows on rotation/resize. Portrait phones get a "Rotate your device" overlay.
- **Reconnect-safe sessions.** The session token is a 192-bit random string; the `rejoin` handler restores the exact seat and hand.
- **Rate limiting.** Room creation, joining, reactions and offline skipping are throttled; card plays use a burst-friendly token bucket so fast consecutive tricks are never punished, while spam is capped.
- **Rooms live in memory.** Restarting the server clears all rooms (the UI will gracefully return you home and clear your saved session). This is why the realtime server runs as one persistent process rather than on serverless functions.
- **Placements are server-tracked.** `GameEngine.placements` stores player ids in finish order; each finisher gets a 1-based `place`, assigned in the order final cards were played (seat order breaks ties) or immediately when a last card is handed over. Players who leave mid-game are never given a placement and cannot be crowned the Katthe.
- **Last-card request state machine.** `pendingAsk` pauses normal play (`playCard`/`autoPlayCard` reject while it is open), swaps the turn timer for a 15-second ask window in `roomManager.syncTurnTimer`, and is resolved only by the target (or a timeout, which counts as "keep it"). The asker's `askUsedSeq` limits them to one ask per turn.
- **Clean table centre.** The middle of the felt never shows "Trick 1, 2, 3…". It names who the table is waiting for (`Waiting for Ravi…`), shows a pending last-card request, or shows the led suit once cards are on the table.
- **Hands-free host badge.** Hosts are marked with a `Host` tag in the lobby and no longer wear a crown on avatars — the only crowning is the Katthe reveal.
- **Audio.** Synth effects are generated with oscillators; the Faahhhh! clip is a single small MP3 fetched lazily and preloaded after the first user gesture.
- **Voice chat.** WebRTC audio mesh with deterministic offerers (lower player id initiates), public STUN by default and optional custom ICE servers from `public/config.js`. The server relays signalling only between sockets whose seats both have `voice` enabled (size-capped at 20 KB and burst-limited); the `voice` flag resets on disconnect/rejoin so a fresh tab must opt in again.
- **Trick reveal pause.** A finished trick is never resolved in the same broadcast that plays its last card. `GameEngine` stores a `resolving` record (normal win or Faahhhh! pickup, with the resolving `resolveAt`), clears the current turn and blocks `playCard`/`askLastCard`/`autoPlayCard` with `RESOLVING` while `RoomManager.syncTurnTimer` runs a single resolve timer. Every client's state therefore still contains all trick cards — including the last player's — and after the beat the timer calls `finishResolve()` (discard or pickup, safe/placement/end-of-game checks) and broadcasts the next turn. If a player leaves during the beat, the pending winner/picker is retargeted without cancelling the timer.
- **Developer-gated voice packs.** The catalog is built from two sources: repo-seeded packs in `voice-packs/` and runtime uploads in `data/voice-packs/` (or `VOICE_PACKS_DIR`). Uploads are sniffed from magic bytes (MP3/WAV/OGG/M4A/WebM/FLAC/AAC), capped at 1 MB and 28-character names, and deduplicated by name. `POST /api/voice-packs?name=…` compares `X-Dev-Token` against `DEV_TOKEN` with a constant-time hash check and locks out an IP after repeated failures. The `voicePack` socket event only carries a pack id; the server validates it and broadcasts `{ playerId, name, pack, ts }` to the room, and clients fetch/play the audio URL through `Sound.playUrl`.

---

## Testing

```bash
npm test
```

- `tests/engine.test.js` covers deck scaling, shuffle integrity, dealing, the fixed Ace-of-Spades opening, hidden-info serialisation, rejection of bad moves, follow-suit, Faahhhh! pickup and leader rules, first-trick safety, multi-deck ties, safe players and placements, auto-play, removing players mid-trick, the trick reveal pause (last card visible to every player, play/ask blocked while resolving, leaving mid-beat), the ask-for-last-card rule (eligibility, give/decline/timeout, once per turn, cancellation on leave, instant game end) and the Katthe reveal data.
- `tests/socket.test.js` boots the real server on an ephemeral port and drives real Socket.io clients through room creation/joining, host-only controls, hidden information checks, the automatic Ace-of-Spades opening, move validation over the wire, kicking, host transfer, reconnect/takeover, a full auto-played game to the Katthe (also verifying the number of cards in hands + table + discard stays equal to the shoe at every state), the reveal-pause broadcasts over real sockets (all three players receive the final card before discard/pickup), the last-card request flow including the timeout callback, voice-chat flags/signalling relay rules, and voice packs (seed packs in room state, developer-token gating, audio sniffing, duplicate rejection, audio serving, and the throttled room-wide `voicePack` broadcast).

---

## Deploying online

### Why the frontend and realtime server are separate on Vercel

Vercel Functions can now terminate WebSocket connections, but each connection can land on **a different function instance**, and this game keeps authoritative rooms in memory on a single process. For reliable multiplayer, the Socket.io server must run as **one persistent Node instance** (Render, Railway, Fly.io, a VPS, etc.). Vercel is a great host for the static frontend, which then connects to that realtime origin.

The frontend is already set up for this: it bundles its own Socket.io client, and `npm run build` writes the realtime server URL into `public/config.js` from the `SOCKET_URL` environment variable.

### Option A — Vercel frontend + Render realtime server (recommended)

1. **Push the project to GitHub / GitLab.**

2. **Deploy the realtime server on Render.**
   - In Render: **New → Blueprint**, pick the repository. The included `render.yaml` creates a free Node web service named `katthe-server` with build command `npm ci --omit=dev`, start command `npm start`, health check `/healthz`.
   - After the first deploy, copy the service URL, e.g. `https://katthe-server.onrender.com`.
   - Add an environment variable `CORS_ORIGIN` with your Vercel URL once you know it (e.g. `https://katthe.vercel.app`). You can allow preview URLs too as a comma-separated list, or leave it empty/`*` while testing.
   - *Free plan note:* Render free web services spin down after inactivity. The first connection after a quiet period can take 30–60 seconds to wake; the UI shows a "Can't reach the game server yet — retrying…" toast until it does.

3. **Deploy the static frontend on Vercel.**
   - Via the dashboard: **Add New → Project**, import the repo, and set:
     - **Framework Preset:** Other
     - **Build Command:** `npm run build` (already in `vercel.json`)
     - **Output Directory:** `public` (already in `vercel.json`)
     - **Environment Variable:** `SOCKET_URL = https://katthe-server.onrender.com`
   - Or via CLI:
     ```bash
     npx vercel@latest link
     npx vercel@latest env add SOCKET_URL production   # paste the Render URL
     npx vercel@latest --prod
     ```
   - `vercel.json` already adds no-cache headers for `/config.js`, security headers (including `microphone=(self)` so the deployed page may use voice chat), and a clean-URLs setup. If you want a TURN relay for voice, add an `ICE_SERVERS` environment variable with your JSON server list before deploying.

4. **Lock down CORS (optional but tidy).** Set `CORS_ORIGIN` on Render to your final Vercel origin and let it redeploy. Then open the Vercel URL on two phones (one on Wi-Fi, one on mobile data), create a room, and join with the 5-character code.

5. **If you use a custom domain**, add it to the Vercel project and add that origin to `CORS_ORIGIN` on Render.

### Option B — Single-host deploy (simplest)

The live site is deployed this way: the public GitHub repo [`vikyath25/katthe`](https://github.com/vikyath25/katthe) is connected to the Render web service `katthe-server` (defined in `render.yaml`, Singapore region, free plan), built from `main` (trigger a redeploy with `render deploys create srv-dcjcha0n74is73bcbtug --confirm`). The live URL is **https://katthe-server.onrender.com**. You can run the whole app the same way on Render/Railway/Fly without Vercel:

- Build command: `npm ci --omit=dev` (or `npm install`) · Start command: `npm start` · Health check: `/healthz`.
- Leave `SOCKET_URL` unset; `public/config.js` defaults to same-origin.
- No CORS configuration is needed because everything is served from one origin.
- Set a `DEV_TOKEN` secret on the service to enable adding voice packs from the UI (leave it unset to keep uploads disabled). Uploaded packs on Render's free plan are ephemeral — keep permanent clips in `voice-packs/`.

### Option C — Quick public link with ngrok

```bash
npm start
# in another terminal
ngrok http 3000
```

Share the `https://…ngrok-free.app` URL. (Free ngrok shows an interstitial page first on some plans.)

### Behind Nginx / a reverse proxy

Proxy both HTTP and WebSocket upgrades to the Node port, for example:

```nginx
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

Socket.io is configured with an origin allowlist (or reflection when `CORS_ORIGIN` is empty) and long ping intervals, so it works cross-origin and through typical proxies.

---

## Troubleshooting

- **Friends can't open a Network link** — check they are on the same Wi-Fi (not guest Wi-Fi / mobile data) and allow Node through the firewall on private networks. For players on different networks, use the Vercel + Render setup above.
- **Vercel page loads but stays on "Can't reach the game server yet"** — `SOCKET_URL` was not set (or the realtime server is asleep/CORS-blocked). Set `SOCKET_URL` in the Vercel project's environment variables and redeploy, make sure the Render service is awake, and check that `CORS_ORIGIN` on Render includes the Vercel origin (or is empty/`*` while testing). The browser console will show the Socket.io connection error.
- **First connection after a quiet period is slow** — Render's free plan cold-starts; give it up to a minute and the client reconnects automatically.
- **"No room with that code"** — codes are 5 characters from an unambiguous alphabet (`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`); the room may also have been emptied/restarted.
- **"Port 3000 is already in use"** — start with another port: `PORT=3001 npm start` (PowerShell: `$env:PORT=3001; npm start`).
- **Swipe doesn't send a card** — make sure the card is legal (bright, not dimmed). Tap once to lift it, then drag upward well past its top edge; on desktop you can also press Enter/Space or tap the selected card twice.
- **No sound** — browsers only allow audio after the first tap/click; the first interaction unlocks it. Use the 🔊 button in the top bar to mute/unmute.
- **Voice chat button says it needs HTTPS, or the mic never starts** — browsers only allow microphone access on `https://` or `localhost`. A `http://192.168.x.x` Network link is fine for the card game but not for voice; use the Vercel HTTPS URL for voice chat, and accept the browser's microphone prompt.
- **Voice chat joins (green mic dot shows) but you can't hear someone / they can't hear you** — both players must have joined voice and be connected, and browsers may need one tap on the page before remote audio can play (the game hints "Tap the screen to enable voice audio"). Very strict networks (symmetric NAT, corporate firewalls) can block direct WebRTC audio: configure a TURN server through the `ICE_SERVERS` build variable (covers cases where public STUN alone fails).
- **The "Ask *name*" button is missing** — it only appears on your own turn, when the next active player (skipping anyone already safe) has exactly one card left, and only after you haven't already asked this turn. The target has 15 seconds to answer; if they leave, the request is cancelled.
- **Adding a voice pack says "Only the developer can add voice packs"** — the key you typed doesn't match the server's `DEV_TOKEN`. Ask the developer for the key. If the button isn't there at all / uploads return "disabled", the server has no `DEV_TOKEN` set.
- **A voice pack I added earlier disappeared after a while** — on Render's free plan the server disk is wiped on every deploy or restart. Packs committed to `voice-packs/` are permanent; clips uploaded through the UI are temporary.
- **The last card of a trick vanished too fast (or the beat feels slow)** — the reveal pause defaults to 1.3 s for a normal trick and 1.6 s for a Faahhhh! cut; tune `KATTHE_TRICK_REVEAL_MS` / `KATTHE_TOCHOO_REVEAL_MS`.
- **Cards don't appear to animate** — the UI respects the system "reduce motion" accessibility setting.
