'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAX_NAME_LENGTH = 28;
const MAX_UPLOAD_BYTES = 1024 * 1024; // 1 MB per clip
const MAX_UPLOADED_PACKS = 40;
const PACK_ID_RE = /^[a-z0-9][a-z0-9-]{1,47}$/;
const SAFE_FILE_RE = /^[A-Za-z0-9._-]+$/;

/** Trim, collapse whitespace, strip control chars and angle brackets. */
function sanitizePackName(raw) {
  if (typeof raw !== 'string') return '';
  return [...raw
    .replace(/[\u0000-\u001F\u007F<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()]
    .slice(0, MAX_NAME_LENGTH)
    .join('')
    .trim();
}

/**
 * Identify an audio clip from its leading bytes instead of trusting the
 * browser-declared MIME type. Returns { mime, ext } or null.
 */
function sniffAudio(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  const head = buf.subarray(0, 12);

  if (head.subarray(0, 3).toString('latin1') === 'ID3') return { mime: 'audio/mpeg', ext: 'mp3' };
  // Raw MPEG audio frame sync: 11 set bits, layer bits non-zero.
  if (head[0] === 0xff && (head[1] & 0xe0) === 0xe0 && (head[1] & 0x06) !== 0x00) {
    return { mime: 'audio/mpeg', ext: 'mp3' };
  }
  if (head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WAVE') {
    return { mime: 'audio/wav', ext: 'wav' };
  }
  if (head.subarray(0, 4).toString('latin1') === 'OggS') return { mime: 'audio/ogg', ext: 'ogg' };
  if (head.subarray(4, 8).toString('latin1') === 'ftyp') return { mime: 'audio/mp4', ext: 'm4a' };
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
    return { mime: 'audio/webm', ext: 'webm' };
  }
  if (head.subarray(0, 4).toString('latin1') === 'fLaC') return { mime: 'audio/flac', ext: 'flac' };
  // ADTS AAC frame sync: 12 set bits with layer bits 00.
  if (head[0] === 0xff && (head[1] & 0xf6) === 0xf0) return { mime: 'audio/aac', ext: 'aac' };
  return null;
}

function readFileHead(file, bytes = 64) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(bytes);
    const read = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, read);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function publicPack(entry) {
  return { id: entry.id, name: entry.name, audioUrl: `/voice-packs/${entry.id}/audio` };
}

/**
 * Catalog of named audio clips ("voice packs").
 *
 * Two sources are merged:
 *  - seed packs committed to the repository under `voice-packs/` (curated by
 *    the developer, survive redeploys);
 *  - packs uploaded at runtime by the developer (kept on disk under `dataDir`
 *    together with a manifest, so they survive restarts that keep the disk).
 *
 * Every upload is sniffed as real audio, size-limited and stripped of any
 * client-supplied file name.
 */
class VoicePackStore {
  constructor({ seedDir, dataDir }) {
    this.seedDir = seedDir;
    this.dataDir = dataDir;
    this.manifestFile = path.join(dataDir, 'packs.json');
    this.packs = [];
    this.load();
  }

  _readManifest(file) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  _entryFrom(entry, dir, builtin) {
    if (!entry || typeof entry.id !== 'string' || !PACK_ID_RE.test(entry.id)) return null;
    const name = sanitizePackName(entry.name);
    if (!name) return null;
    if (typeof entry.file !== 'string' || !SAFE_FILE_RE.test(entry.file) || entry.file.includes('..')) return null;
    const fullPath = path.join(dir, entry.file);
    let stat;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      return null;
    }
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_UPLOAD_BYTES) return null;
    const sniffed = sniffAudio(readFileHead(fullPath));
    if (!sniffed) return null;
    return {
      id: entry.id,
      name,
      file: entry.file,
      path: fullPath,
      mime: sniffed.mime,
      size: stat.size,
      builtin,
    };
  }

  load() {
    const packs = [];
    const seen = new Set();
    const add = (entry, dir, builtin) => {
      const built = this._entryFrom(entry, dir, builtin);
      if (!built || seen.has(built.id)) return;
      seen.add(built.id);
      packs.push(built);
    };

    for (const entry of this._readManifest(path.join(this.seedDir, 'packs.json'))) {
      add({ ...entry, builtin: true }, this.seedDir, true);
    }
    for (const entry of this._readManifest(this.manifestFile)) {
      add(entry, this.dataDir, false);
    }
    this.packs = packs;
  }

  /** Public catalog safe to send to every client. */
  list() {
    return this.packs.map(publicPack);
  }

  get(id) {
    if (typeof id !== 'string') return null;
    return this.packs.find((p) => p.id === id) || null;
  }

  resolveAudio(id) {
    const pack = this.get(id);
    if (!pack) return null;
    return { path: pack.path, mime: pack.mime, size: pack.size };
  }

  uploadedCount() {
    return this.packs.filter((p) => !p.builtin).length;
  }

  _writeManifest() {
    const entries = this.packs
      .filter((p) => !p.builtin)
      .map((p) => ({ id: p.id, name: p.name, file: p.file, mime: p.mime, addedAt: p.addedAt }));
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.manifestFile}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(entries, null, 2), 'utf8');
    fs.renameSync(tmp, this.manifestFile);
  }

  /**
   * Add a developer-uploaded voice pack (name + audio).
   * Returns { ok: true, pack } or { ok: false, status, error }.
   */
  add({ name: rawName, buffer, declaredType = '' }) {
    const name = sanitizePackName(rawName);
    if (!name) {
      return { ok: false, status: 400, error: 'Give the voice pack a name (1\u201328 characters).' };
    }
    if (declaredType && declaredType !== 'application/octet-stream' && !declaredType.startsWith('audio/')) {
      return { ok: false, status: 415, error: 'Only audio files can become voice packs.' };
    }
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      return { ok: false, status: 400, error: 'Pick an audio clip to upload.' };
    }
    if (buffer.length > MAX_UPLOAD_BYTES) {
      return { ok: false, status: 413, error: 'Audio clips can be at most 1 MB.' };
    }
    const sniffed = sniffAudio(buffer);
    if (!sniffed) {
      return {
        ok: false,
        status: 415,
        error: 'Unsupported audio file. Use MP3, WAV, M4A, OGG, WebM, FLAC or AAC.',
      };
    }
    if (this.uploadedCount() >= MAX_UPLOADED_PACKS) {
      return { ok: false, status: 400, error: `This server already holds ${MAX_UPLOADED_PACKS} uploaded voice packs.` };
    }
    const dup = this.packs.find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (dup) {
      return { ok: false, status: 409, error: `A voice pack named \u201C${dup.name}\u201D already exists.` };
    }

    let id;
    do {
      id = `p_${crypto.randomBytes(5).toString('hex')}`;
    } while (this.packs.some((p) => p.id === id));

    const file = `${id}.${sniffed.ext}`;
    const fullPath = path.join(this.dataDir, file);
    const entry = {
      id,
      name,
      file,
      path: fullPath,
      mime: sniffed.mime,
      size: buffer.length,
      builtin: false,
      addedAt: Date.now(),
    };

    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(fullPath, buffer);
      this.packs.push(entry);
      this._writeManifest();
    } catch {
      this.packs = this.packs.filter((p) => p !== entry);
      try { fs.unlinkSync(fullPath); } catch { /* ignore */ }
      return { ok: false, status: 500, error: 'Could not save the voice pack on the server.' };
    }
    return { ok: true, pack: publicPack(entry) };
  }
}

module.exports = {
  VoicePackStore,
  sanitizePackName,
  sniffAudio,
  publicPack,
  MAX_NAME_LENGTH,
  MAX_UPLOAD_BYTES,
};
