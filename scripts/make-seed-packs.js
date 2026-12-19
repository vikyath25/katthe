'use strict';

// Builds the bundled "seed" voice packs committed to the repository under
// voice-packs/ (premium, deterministic synth clips — no external downloads).
// Run with: node scripts/make-seed-packs.js
//
// To add more built-in packs, drop an MP3/WAV/M4A/OGG/WebM file into
// voice-packs/ and add an entry { id, name, file } to voice-packs/packs.json.
// Packs uploaded from the app (developer key) are stored separately.

const fs = require('fs');
const path = require('path');

const OUT_DIR = path.join(__dirname, '..', 'voice-packs');
const SAMPLE_RATE = 22050;

function writeWav(file, samples) {
  const count = samples.length;
  const data = Buffer.alloc(count * 2);
  for (let i = 0; i < count; i += 1) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    data.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'latin1');
  header.write('fmt ', 12, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([header, data]));
}

function normalize(samples, peak = 0.86) {
  let max = 0;
  for (const s of samples) max = Math.max(max, Math.abs(s));
  if (max > 0) {
    const scale = peak / max;
    for (let i = 0; i < samples.length; i += 1) samples[i] *= scale;
  }
  return samples;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------- Sad Trombone
// Classic four-note "wah wah wah waaah" with vibrato and a sinking last note.
function sadTrombone() {
  const sr = SAMPLE_RATE;
  const notes = [
    { f: 233.08, d: 0.3, bend: 0 },
    { f: 220.0, d: 0.3, bend: 0 },
    { f: 207.65, d: 0.3, bend: 0 },
    { f: 196.0, d: 0.95, bend: 1 },
  ];
  const gap = 0.035;
  const total = Math.ceil((notes.reduce((s, n) => s + n.d + gap, 0) + 0.05) * sr);
  const out = new Float32Array(total);
  const harmonics = [1, 0.52, 0.3, 0.17, 0.09, 0.05];

  let cursor = 0.02;
  for (const note of notes) {
    const start = Math.floor(cursor * sr);
    const len = Math.floor(note.d * sr);
    let phase = 0;
    for (let i = 0; i < len; i += 1) {
      const t = i / sr;
      const late = t / note.d;
      // Vibrato fades in; the last note sags in pitch like a deflating horn.
      const vibDepth = note.bend ? 0.018 + 0.03 * late : 0.012 * Math.min(1, t / 0.2);
      const vib = Math.sin(2 * Math.PI * 6.2 * t) * vibDepth;
      const sag = note.bend ? -0.11 * late * late : 0;
      const freq = note.f * (1 + vib + sag);
      phase += (2 * Math.PI * freq) / sr;

      let tone = 0;
      const wah = 1 + 0.28 * Math.sin(2 * Math.PI * 3.1 * t + 0.6);
      for (let h = 0; h < harmonics.length; h += 1) {
        tone += harmonics[h] * (h >= 2 ? wah : 1) * Math.sin((h + 1) * phase);
      }
      const attack = Math.min(1, t / 0.022);
      const release = note.bend
        ? Math.min(1, (note.d - t) / 0.32)
        : Math.min(1, (note.d - t) / 0.06);
      const env = attack * Math.max(0, release) * (1 - 0.18 * late);
      const idx = start + i;
      if (idx < total) out[idx] += tone * env * 0.55;
    }
    cursor += note.d + gap;
  }
  return normalize(Array.from(out), 0.84);
}

// ---------------------------------------------------------------- Drumroll
// Accelerating snare roll with a crescendo into a final crash.
function drumroll() {
  const sr = SAMPLE_RATE;
  const rollEnd = 1.5;
  const crashLen = 0.55;
  const total = Math.ceil((rollEnd + crashLen + 0.05) * sr);
  const out = new Float32Array(total);
  const rand = mulberry32(0x4b415454); // "KATT"

  const hits = [];
  let t = 0.02;
  while (t < rollEnd) {
    const progress = t / rollEnd;
    const amp = 0.14 + 0.72 * Math.pow(progress, 1.5);
    hits.push({ start: t, amp, crash: false });
    const spacing = 0.036 - 0.017 * progress + (rand() - 0.5) * 0.005;
    t += Math.max(0.012, spacing);
  }
  hits.push({ start: rollEnd, amp: 0.95, crash: true });

  for (const hit of hits) {
    const start = Math.floor(hit.start * sr);
    const len = Math.floor((hit.crash ? crashLen : 0.16) * sr);
    let prevNoise = 0;
    for (let i = 0; i < len; i += 1) {
      const idx = start + i;
      if (idx >= total) break;
      const tt = i / sr;
      const raw = rand() * 2 - 1;
      if (hit.crash) {
        // Bright crash: noise shaped by a gentle bisquare high-pass.
        const bright = raw - prevNoise * 0.6;
        prevNoise = raw;
        const env = Math.exp(-tt / 0.19) * Math.min(1, tt / 0.004);
        out[idx] += bright * env * hit.amp * 0.5
          + Math.sin(2 * Math.PI * 72 * tt) * Math.exp(-tt / 0.16) * hit.amp * 0.3;
      } else {
        const snareEnv = Math.exp(-tt / 0.02);
        const body = Math.sin(2 * Math.PI * (196 - 70 * tt) * tt) * Math.exp(-tt / 0.028);
        out[idx] += (raw * snareEnv * 0.62 + body * 0.42) * hit.amp;
      }
    }
  }

  const shaped = Array.from(out, (v) => Math.tanh(v * 1.35));
  return normalize(shaped, 0.85);
}

// ------------------------------------------------------------------- build

fs.mkdirSync(OUT_DIR, { recursive: true });
writeWav(path.join(OUT_DIR, 'sad-trombone.wav'), sadTrombone());
writeWav(path.join(OUT_DIR, 'drumroll.wav'), drumroll());
fs.writeFileSync(
  path.join(OUT_DIR, 'packs.json'),
  `${JSON.stringify([
    { id: 'seed-sad-trombone', name: 'Sad Trombone', file: 'sad-trombone.wav' },
    { id: 'seed-drumroll', name: 'Drumroll', file: 'drumroll.wav' },
  ], null, 2)}\n`,
  'utf8',
);
for (const file of ['sad-trombone.wav', 'drumroll.wav']) {
  console.log(`${file}: ${fs.statSync(path.join(OUT_DIR, file)).size} bytes`);
}
