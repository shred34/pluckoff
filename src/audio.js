// Sample-based audio — pentatonic major, 5 octaves

let _ac = null;
let _lastActivity = 0;
const SILENCE_TIMEOUT = 4.0;
let _buffers = new Map();
let _loadPromise = null;
let _bufferPromises = new Map();
let _impactSource = null;
let _impactGain = null;

function ac() {
  if (!_ac) _ac = new (window.AudioContext || window.webkitAudioContext)();
  if (_ac.state === "suspended") _ac.resume();
  _lastActivity = performance.now() / 1000;
  return _ac;
}

// C pentatonic major — 5 octaves (C D E G A)
const NOTE_NAMES = ["C", "D", "E", "G", "A"];

const BASE_URL = new URL("../NOTE MUSIQUE/", import.meta.url);

const SAMPLE_PATHS = {
  basse: {
    grave: {
      C: "BASSEonly/Cgrave.mp3",
      D: "BASSEonly/Dgrave.mp3",
      E: "BASSEonly/Egrave.mp3",
      G: "BASSEonly/Ggrave.mp3",
      A: "BASSEonly/Agrave.mp3",
    },
    moingrave: {
      C: "BASSEonly/Cmoingrave.mp3",
      D: "BASSEonly/Dmoingrave.mp3",
      E: "BASSEonly/Emoingrave.mp3",
      G: "BASSEonly/Gmoingrave.mp3",
      A: "BASSEonly/Amoingrave.mp3",
    },
  },
  midle: {
    midle: {
      C: "MIDLE/Cmidle.mp3",
      D: "MIDLE/Dmidle.mp3",
      E: "MIDLE/Emidle.mp3",
      G: "MIDLE/Gmidle.mp3",
      A: "MIDLE/Amidle.mp3",
    },
    midlePLUS: {
      C: "MIDLE/CmidlePLUS.mp3",
      D: "MIDLE/DmidlePLUS.mp3",
      E: "MIDLE/EmidlePLUS.mp3",
      G: "MIDLE/GmidlePLUS.mp3",
      A: "MIDLE/AmidlePLUS.mp3",
    },
  },
  aigue: {
    aigue: {
      C: "AIGUE/CAigue.mp3",
      D: "AIGUE/DAigue.mp3",
      E: "AIGUE/EAigue.mp3",
      G: "AIGUE/GAigue.mp3",
      A: "AIGUE/AAigue.mp3",
    },
    plusAigue: {
      C: "AIGUE/CplusAigue.mp3",
      D: "AIGUE/DplusAigue.mp3",
      E: "AIGUE/EplusAigue.mp3",
      G: "AIGUE/GplusAigue.mp3",
      A: "AIGUE/AplusAigue.mp3",
    },
  },
  combo: {
    graveaigue: {
      C: "BASSE(+aigue)/Cgraveaigue.mp3",
      D: "BASSE(+aigue)/Dgraveaigue.mp3",
      E: "BASSE(+aigue)/Egraveaigue.mp3",
      G: "BASSE(+aigue)/Ggraveaigue.mp3",
      A: "BASSE(+aigue)/Agraveaigue.mp3",
    },
  },
};

function finiteOr(v, fallback) {
  return Number.isFinite(v) ? v : fallback;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function radiusToNoteIdx(r, minR, maxR, octave = 2) {
  const rr = finiteOr(r, minR);
  const mn = finiteOr(minR, 1);
  const mx = finiteOr(maxR, mn + 1);
  const oc = clamp(Math.round(finiteOr(octave, 2)), 0, 4);
  const denom = Math.max(0.001, mx - mn + 0.001);
  const raw = (rr - mn) / denom;
  const u = clamp(raw, 0, 1);
  const t = 1 - Math.pow(u, 0.65);
  return clamp(oc * 5 + Math.round(t * 4), 0, 24);
}

export function noteToFreq(idx) {
  return idx;
}

function sampleUrl(path) {
  return new URL(path, BASE_URL).toString();
}

function noteNameFromIdx(noteIdx) {
  const i = clamp(Math.round(finiteOr(noteIdx, 12)), 0, 24);
  return NOTE_NAMES[i % 5];
}

function resolveSample(noteIdx, eventType) {
  const note = noteNameFromIdx(noteIdx);

  if (eventType === "impact") {
    return SAMPLE_PATHS.combo.graveaigue[note];
  }

  if (eventType === "propagate") {
    return SAMPLE_PATHS.aigue.aigue[note];
  }

  return SAMPLE_PATHS.midle.midle[note];
}

async function decodeSample(ctx, url) {
  const res = await fetch(url);
  const data = await res.arrayBuffer();
  return ctx.decodeAudioData(data);
}

export function preloadSamples() {
  if (_loadPromise) return _loadPromise;
  const ctx = ac();
  const urls = new Set();

  for (const family of Object.values(SAMPLE_PATHS)) {
    for (const variant of Object.values(family)) {
      for (const path of Object.values(variant)) urls.add(sampleUrl(path));
    }
  }

  _loadPromise = Promise.all(
    [...urls].map(async (url) => {
      const buffer = await decodeSample(ctx, url);
      _buffers.set(url, buffer);
    }),
  ).catch(() => {
    _loadPromise = null;
  });

  return _loadPromise;
}

function playSampleNow(ctx, buffer, vol, eventType) {
  const src = ctx.createBufferSource();
  src.buffer = buffer;

  const g = ctx.createGain();
  g.gain.value = vol;

  src.connect(g);
  g.connect(ctx.destination);

  if (eventType === "impact") {
    const now = ctx.currentTime;
    if (_impactGain) {
      _impactGain.gain.cancelScheduledValues(now);
      _impactGain.gain.setValueAtTime(_impactGain.gain.value, now);
      _impactGain.gain.linearRampToValueAtTime(0.2, now + 0.05);
    }

    _impactSource = src;
    _impactGain = g;
    src.onended = () => {
      if (_impactSource === src) {
        _impactSource = null;
        _impactGain = null;
      }
    };
  }

  src.start();
}

function playSample({
  noteIdx,
  eventType = "departure",
  energy = 0.5,
  gain = 1,
}) {
  const path = resolveSample(noteIdx, eventType);
  const url = sampleUrl(path);
  const buffer = _buffers.get(url);
  const ctx = ac();
  const vol = Math.max(0.05, Math.min(1, 0.3 + energy * 0.85)) * gain;

  if (buffer) {
    playSampleNow(ctx, buffer, vol, eventType);
    return;
  }

  if (!_bufferPromises.has(url)) {
    _bufferPromises.set(
      url,
      decodeSample(ctx, url)
        .then((decoded) => {
          if (decoded) _buffers.set(url, decoded);
          _bufferPromises.delete(url);
          return decoded;
        })
        .catch(() => {
          _bufferPromises.delete(url);
          return null;
        }),
    );
  }

  const pending = _bufferPromises.get(url);
  if (!pending) return;
  pending.then((decoded) => {
    if (!decoded) return;
    playSampleNow(ctx, decoded, vol, eventType);
  });
}

// ── Public API ────────────────────────────────────────────────────────────

export function playNote({
  noteIdx,
  energy = 0.5,
  radius = 15,
  minR = 5,
  maxR = 30,
}) {
  const e = clamp(finiteOr(energy, 0.5), 0, 1);
  playSample({ noteIdx, eventType: "departure", energy: e, gain: 1.5 });
}

export function playPropagation({
  noteIdx,
  energy = 0.5,
  radius = 15,
  minR = 5,
  maxR = 30,
}) {
  const e = clamp(finiteOr(energy, 0.5), 0, 1);
  playSample({ noteIdx, eventType: "propagate", energy: e, gain: 1.3 });
}

export function playImpact({
  noteIdx,
  energy = 0.4,
  radius = 15,
  minR = 5,
  maxR = 30,
}) {
  const e = clamp(finiteOr(energy, 0.4), 0, 1);
  playSample({ noteIdx, eventType: "impact", energy: e, gain: 0.4 });
}

export function playPop() {
  const ctx = ac();
  const url = sampleUrl(SAMPLE_PATHS.midle.midlePLUS.A);
  const buffer = _buffers.get(url);
  const vol = 0.7;

  if (buffer) {
    playSampleNow(ctx, buffer, vol, "pop");
    return;
  }

  if (!_bufferPromises.has(url)) {
    _bufferPromises.set(
      url,
      decodeSample(ctx, url)
        .then((decoded) => {
          if (decoded) _buffers.set(url, decoded);
          _bufferPromises.delete(url);
          return decoded;
        })
        .catch(() => {
          _bufferPromises.delete(url);
          return null;
        }),
    );
  }

  const pending = _bufferPromises.get(url);
  if (!pending) return;
  pending.then((decoded) => {
    if (!decoded) return;
    playSampleNow(ctx, decoded, vol, "pop");
  });
}

export function resume() {
  ac();
}

// ── Game Over sound ────────────────────────────────────────────────────────
// 5 descending bass notes: A grave → G grave → E grave → D moingrave → C moingrave
// Fast and dark, ending on the deepest available bass samples.
export function playGameOver() {
  const ctx = ac();
  const notes = [
    SAMPLE_PATHS.basse.grave.A,
    SAMPLE_PATHS.basse.grave.G,
    SAMPLE_PATHS.basse.grave.E,
    SAMPLE_PATHS.basse.moingrave.D,
    SAMPLE_PATHS.basse.moingrave.C,
  ];
  const delays = [0, 0.20, 0.38, 0.54, 0.70]; // fast, accelerating descent
  const vol = 0.9;

  notes.forEach((path, i) => {
    const url = sampleUrl(path);
    const playAt = ctx.currentTime + delays[i];

    const doPlay = (buffer) => {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const g = ctx.createGain();
      g.gain.value = vol;
      src.connect(g);
      g.connect(ctx.destination);
      src.start(playAt);
    };

    const cached = _buffers.get(url);
    if (cached) {
      doPlay(cached);
      return;
    }

    // Load on demand if not cached yet
    if (!_bufferPromises.has(url)) {
      _bufferPromises.set(
        url,
        decodeSample(ctx, url)
          .then((decoded) => {
            if (decoded) _buffers.set(url, decoded);
            _bufferPromises.delete(url);
            return decoded;
          })
          .catch(() => {
            _bufferPromises.delete(url);
            return null;
          }),
      );
    }
    const pending = _bufferPromises.get(url);
    if (!pending) return;
    pending.then((decoded) => {
      if (!decoded) return;
      doPlay(decoded);
    });
  });
}

// ── Sequencer ──────────────────────────────────────────────────────────────
const SEQ_MEMORY = 6;

export class Sequencer {
  constructor() {
    this._slots = [];
    this._active = false;
    this._lastHit = 0;
  }

  init(count) {
    this._slots = Array.from({ length: count }, (_, i) => ({
      mem: [],
      head: 0,
      next: 1.5 + i * 0.22,
      interval: 0.5 + Math.random() * 0.3,
    }));
  }

  record(clusterIdx, noteIdx) {
    const s = this._slots[clusterIdx];
    if (!s) return;
    s.mem.push(noteIdx);
    if (s.mem.length > SEQ_MEMORY) s.mem.shift();
    s.interval = Math.max(0.28, s.interval * 0.94);
    this._lastHit = performance.now() / 1000;
    this._active = true;
  }

  update(time, onPulse) {
    const now = performance.now() / 1000;
    if (this._active && now - this._lastHit > SILENCE_TIMEOUT) {
      this._active = false;
      for (const s of this._slots) s.interval = 0.8;
    }

    for (let i = 0; i < this._slots.length; i++) {
      const s = this._slots[i];
      if (!s.mem.length || !this._active) continue;
      if (time < s.next) continue;

      const noteIdx = s.mem[s.head % s.mem.length];
      s.head++;
      s.interval = Math.max(0.25, s.interval + (Math.random() - 0.5) * 0.06);
      s.next = time + s.interval;

      if (_ac) {
        playNote({ noteIdx, energy: 0.18, distance: 0 });
        if (onPulse) onPulse(i, noteIdx);
      }
    }
  }
}
