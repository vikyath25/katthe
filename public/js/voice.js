// Voice chat: a small WebRTC audio mesh.
//
// The game server only relays signaling (offers/answers/ICE candidates) between
// seats that have voice switched on; the audio itself flows directly between
// browsers. Joining captures the microphone, leaving stops it completely.
// Public STUN servers are used for NAT traversal. No TURN relay is bundled, so
// very strict corporate/mobile networks may still block a direct connection.

const DEFAULT_ICE = [
  {
    urls: [
      'stun:stun.l.google.com:19302',
      'stun:stun1.l.google.com:19302',
    ],
  },
];

const RETRY_MS = 1500;

export class VoiceChat {
  constructor({ sendSignal, onChange, onNotice } = {}) {
    this.sendSignal = sendSignal || (() => {});
    this.onChange = onChange || (() => {});
    this.onNotice = onNotice || (() => {});
    this.joined = false;
    this.starting = false;
    this.selfId = null;
    this.localStream = null;
    this.peerIds = new Set();
    this.peers = new Map();
    this.pendingAudio = new Set();
    this.retryTimers = new Set();
    this.unlocked = false;
    this._joinToken = 0;
    this._noticeShown = false;
  }

  get supported() {
    return Boolean(
      window.RTCPeerConnection &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === 'function',
    );
  }

  iceServers() {
    const cfg = window.KATTHE_CONFIG && window.KATTHE_CONFIG.iceServers;
    return Array.isArray(cfg) && cfg.length ? cfg : DEFAULT_ICE;
  }

  _audioLayer() {
    return document.getElementById('voice-layer') || document.body;
  }

  /** Call from a user gesture so blocked remote-audio elements can start. */
  unlock() {
    this.unlocked = true;
    for (const audio of [...this.pendingAudio]) this._tryPlay(audio);
  }

  _tryPlay(audio) {
    if (!audio || !audio.isConnected) {
      this.pendingAudio.delete(audio);
      return;
    }
    try {
      const p = audio.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          this.pendingAudio.delete(audio);
          this._noticeShown = false;
        }).catch(() => {
          this.pendingAudio.add(audio);
          if (!this._noticeShown) {
            this._noticeShown = true;
            this.onNotice('Tap the screen to enable voice audio.');
          }
        });
      } else {
        this.pendingAudio.delete(audio);
      }
    } catch {
      this.pendingAudio.add(audio);
    }
  }

  async join() {
    if (this.joined || this.starting) return { ok: false, error: 'Voice chat is already on.' };
    if (!this.supported) {
      return { ok: false, error: 'Voice chat is not supported in this browser.' };
    }
    if (!window.isSecureContext) {
      return { ok: false, error: 'Voice chat needs HTTPS (or localhost).' };
    }

    const token = this._joinToken + 1;
    this._joinToken = token;
    this.starting = true;
    this.onChange();

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
    } catch (err) {
      if (this._joinToken === token) {
        this.starting = false;
        this.onChange();
      }
      const name = err && err.name;
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        return { ok: false, error: 'Microphone permission is needed for voice chat.' };
      }
      if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        return { ok: false, error: 'No microphone found for voice chat.' };
      }
      return { ok: false, error: 'Could not start your microphone.' };
    }

    if (this._joinToken !== token || !this.starting) {
      for (const track of stream.getTracks()) {
        try { track.stop(); } catch { /* ignore */ }
      }
      return { ok: false, error: 'Voice chat was cancelled.' };
    }

    this.starting = false;
    this.localStream = stream;
    this.joined = true;
    this._noticeShown = false;
    this.onChange();
    return { ok: true };
  }

  leave() {
    this._joinToken += 1;
    this.starting = false;
    this.joined = false;
    this.unlocked = false;
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        try { track.stop(); } catch { /* ignore */ }
      }
    }
    this.localStream = null;
    this._closeAll();
    this.onChange();
  }

  /** Keep peer connections in sync with who is in voice in the room. */
  sync(state) {
    if (!this.joined || !this.localStream) {
      this.selfId = state && state.you ? state.you.id : this.selfId;
      if (this.peers.size || this.peerIds.size) this._closeAll();
      return;
    }
    const meId = state && state.you ? state.you.id : null;
    this.selfId = meId;
    if (!meId) {
      this._closeAll();
      return;
    }

    const voiceIds = new Set();
    // state.players is the complete room roster in every phase.
    for (const p of state.players || []) {
      if (p.id !== meId && p.voice && p.connected !== false) voiceIds.add(p.id);
    }
    this.peerIds = voiceIds;

    for (const peerId of [...this.peers.keys()]) {
      if (!voiceIds.has(peerId)) this._closePeer(peerId);
    }
    for (const peerId of voiceIds) {
      if (this.peers.has(peerId)) continue;
      // Deterministic initiator avoids both sides offering at once: the lower
      // player id sends the offer, the higher id waits for it.
      if (meId < peerId) this._startOffer(peerId);
    }
  }

  async _startOffer(peerId) {
    if (!this.joined || !this.localStream) return;
    const peer = this._ensurePeer(peerId);
    if (!peer) return;
    if (peer.offering || peer.pc.signalingState !== 'stable') return;
    peer.offering = true;
    try {
      const offer = await peer.pc.createOffer();
      if (!this.joined || this.peers.get(peerId) !== peer) return;
      await peer.pc.setLocalDescription(offer);
      if (!this.joined || this.peers.get(peerId) !== peer) return;
      this.sendSignal(peerId, { type: 'offer', sdp: peer.pc.localDescription.sdp });
    } catch {
      if (this.peers.get(peerId) === peer) this._closePeer(peerId);
      if (this.joined && this.peerIds.has(peerId) && this.selfId && this.selfId < peerId) {
        this._scheduleRetry(peerId);
      }
    } finally {
      if (this.peers.get(peerId) === peer) peer.offering = false;
    }
  }

  _scheduleRetry(peerId) {
    const timer = window.setTimeout(() => {
      this.retryTimers.delete(timer);
      if (!this.joined) return;
      if (!this.peerIds.has(peerId) || this.peers.has(peerId)) return;
      if (this.selfId && this.selfId < peerId) this._startOffer(peerId);
    }, RETRY_MS);
    this.retryTimers.add(timer);
  }

  _ensurePeer(peerId) {
    let peer = this.peers.get(peerId);
    if (peer) return peer;
    if (!this.localStream) return null;
    let pc;
    try {
      pc = new RTCPeerConnection({ iceServers: this.iceServers() });
    } catch {
      return null;
    }
    peer = {
      pc,
      audio: null,
      pendingCandidates: [],
      offering: false,
      remoteSet: false,
    };
    this.peers.set(peerId, peer);

    for (const track of this.localStream.getTracks()) {
      try { pc.addTrack(track, this.localStream); } catch { /* ignore */ }
    }

    pc.onicecandidate = (ev) => {
      if (!ev.candidate) return;
      if (this.peers.get(peerId) !== peer) return;
      let candidate = ev.candidate;
      try { if (typeof candidate.toJSON === 'function') candidate = candidate.toJSON(); } catch { /* ignore */ }
      this.sendSignal(peerId, { type: 'candidate', candidate });
    };

    pc.ontrack = (ev) => {
      if (!this.joined || this.peers.get(peerId) !== peer) return;
      let stream = ev.streams && ev.streams[0] ? ev.streams[0] : null;
      if (!stream) {
        stream = new MediaStream();
        try { stream.addTrack(ev.track); } catch { /* ignore */ }
      }
      this._attachAudio(peer, stream);
    };

    pc.onconnectionstatechange = () => {
      if (this.peers.get(peerId) !== peer) return;
      const st = pc.connectionState;
      if (st === 'failed' || st === 'closed') {
        this._closePeer(peerId);
        if (this.joined && this.peerIds.has(peerId) && this.selfId && this.selfId < peerId) {
          this._scheduleRetry(peerId);
        }
      }
    };
    return peer;
  }

  _attachAudio(peer, stream) {
    if (!peer.audio || !peer.audio.isConnected) {
      const audio = document.createElement('audio');
      audio.autoplay = true;
      audio.playsInline = true;
      audio.setAttribute('playsinline', '');
      audio.dataset.voicePeer = '1';
      this._audioLayer().appendChild(audio);
      peer.audio = audio;
    }
    try { peer.audio.srcObject = stream; } catch { /* ignore */ }
    this.pendingAudio.add(peer.audio);
    this._tryPlay(peer.audio);
  }

  async handleSignal(fromId, data) {
    if (!this.joined || !this.localStream) return;
    if (typeof fromId !== 'string' || !fromId || !data || typeof data !== 'object') return;

    if (data.type === 'offer') {
      if (typeof data.sdp !== 'string' || data.sdp.length > 18000) return;
      let peer = this.peers.get(fromId);
      if (peer) {
        const state = peer.pc.connectionState;
        if (state === 'connected' || state === 'connecting') return; // duplicate offer
        if (peer.offering) return;
        this._closePeer(fromId);
        peer = null;
      }
      peer = this._ensurePeer(fromId);
      if (!peer) return;
      try {
        await peer.pc.setRemoteDescription({ type: 'offer', sdp: data.sdp });
        peer.remoteSet = true;
        await this._flushCandidates(peer);
        const answer = await peer.pc.createAnswer();
        if (this.peers.get(fromId) !== peer) return;
        await peer.pc.setLocalDescription(answer);
        if (this.peers.get(fromId) !== peer) return;
        this.sendSignal(fromId, { type: 'answer', sdp: peer.pc.localDescription.sdp });
      } catch {
        if (this.peers.get(fromId) === peer) this._closePeer(fromId);
      }
      return;
    }

    if (data.type === 'answer') {
      const peer = this.peers.get(fromId);
      if (!peer || peer.pc.signalingState !== 'have-local-offer') return;
      if (typeof data.sdp !== 'string' || data.sdp.length > 18000) return;
      try {
        await peer.pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
        peer.remoteSet = true;
        await this._flushCandidates(peer);
      } catch {
        if (this.peers.get(fromId) === peer) this._closePeer(fromId);
      }
      return;
    }

    if (data.type === 'candidate') {
      const peer = this.peers.get(fromId);
      if (!peer || !data.candidate || typeof data.candidate !== 'object') return;
      if (!peer.remoteSet) {
        peer.pendingCandidates.push(data.candidate);
        return;
      }
      try { await peer.pc.addIceCandidate(data.candidate); } catch { /* ignore */ }
    }
  }

  async _flushCandidates(peer) {
    const queued = peer.pendingCandidates.splice(0);
    for (const candidate of queued) {
      try { await peer.pc.addIceCandidate(candidate); } catch { /* ignore */ }
    }
  }

  _closePeer(peerId) {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    this.peers.delete(peerId);
    try {
      peer.pc.onicecandidate = null;
      peer.pc.ontrack = null;
      peer.pc.onconnectionstatechange = null;
      peer.pc.close();
    } catch { /* ignore */ }
    if (peer.audio) {
      this.pendingAudio.delete(peer.audio);
      try { peer.audio.srcObject = null; } catch { /* ignore */ }
      try { peer.audio.remove(); } catch { /* ignore */ }
    }
  }

  _closeAll() {
    for (const peerId of [...this.peers.keys()]) this._closePeer(peerId);
    for (const timer of [...this.retryTimers]) window.clearTimeout(timer);
    this.retryTimers.clear();
    this.peerIds = new Set();
    this.pendingAudio.clear();
  }
}
