// ── Renderer ───────────────────────────────────────────────────────────────
// Palette: background = lightest tones, circles = blues + dark blues.
// HiDPI/Retina aware.

// ── Palette ────────────────────────────────────────────────────────────────
const BLUE_TONES = [
  { r: 64, g: 157, b: 196 }, // #409dc4
  { r: 77, g: 168, b: 207 }, // #4da8cf
  { r: 90, g: 178, b: 218 }, // #5ab2da
  { r: 102, g: 189, b: 230 }, // #66bde6
  { r: 114, g: 200, b: 241 }, // #72c8f1
];

const DARK_BLUE_TONES = [
  { r: 45, g: 79, b: 99 }, // #2d4f63
  { r: 31, g: 59, b: 77 }, // #1f3b4d
  { r: 22, g: 43, b: 54 }, // #162b36
];

const BG_COLORS = [
  { r: 201, g: 233, b: 252 }, // #c9e9fc
  { r: 228, g: 244, b: 253 }, // #e4f4fd
  { r: 255, g: 255, b: 255 }, // #ffffff
];
const BG_DEFAULT = BG_COLORS[2];
const WHITE_BG = { r: 255, g: 255, b: 255 };

// Circles — mapped by radius.
// Largest → blues, smallest → dark blues.
const CIRCLE_COLORS = BLUE_TONES.concat(DARK_BLUE_TONES);

function lerpColor(a, b, t) {
  return {
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
  };
}

function rgbStr(c) {
  return `rgb(${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)})`;
}

// Map radius → color index.
// Large radius → 0, small → last index.
function radiusToColorIdx(r, minR, maxR, count) {
  const range = Math.max(1, maxR - minR);
  const t = 1 - Math.max(0, Math.min(1, (r - minR) / range));
  const maxIdx = Math.max(0, count - 1);
  return Math.min(maxIdx, Math.floor(t * (maxIdx + 0.999)));
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this._dpr = 1;
    this._bgCurrent = { ...BG_DEFAULT };
    this._bgTarget = { ...BG_DEFAULT };
    this._bgPhase = Math.random();
    this._phoneMode = false;
    this._minR = 5;
    this._maxR = 30;
  }

  setRadiusBounds(minR, maxR) {
    this._minR = minR;
    this._maxR = maxR;
  }

  setPhoneMode(isPhone) {
    this._phoneMode = Boolean(isPhone);
  }

  // Background is time-based; keep API for compatibility.
  setBgFromRadius(r) {
    this._bgTarget = { ...BG_DEFAULT };
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const W = window.innerWidth;
    const H = window.innerHeight;

    this.canvas.width = Math.round(W * dpr);
    this.canvas.height = Math.round(H * dpr);
    this.canvas.style.width = W + "px";
    this.canvas.style.height = H + "px";
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.scale(dpr, dpr);
    this._dpr = dpr;
  }

  clear(dt) {
    const d = dt || 0.016;
    const speed = 0.01;
    if (!this._phoneMode) {
      this._bgPhase = (this._bgPhase + d * speed) % 1;
      const scaled = this._bgPhase * BG_COLORS.length;
      const idx = Math.floor(scaled) % BG_COLORS.length;
      const localT = scaled - idx;
      const a = BG_COLORS[idx];
      const b = BG_COLORS[(idx + 1) % BG_COLORS.length];
      this._bgTarget = lerpColor(a, b, localT);
    } else {
      this._bgTarget = { ...WHITE_BG };
    }

    const transition = Math.min(1, d * 6.0);
    this._bgCurrent = lerpColor(this._bgCurrent, this._bgTarget, transition);
    const bg = rgbStr(this._bgCurrent);
    const doc = document.documentElement;
    if (doc && doc.style.backgroundColor !== bg) doc.style.backgroundColor = bg;
    if (document.body && document.body.style.backgroundColor !== bg)
      document.body.style.backgroundColor = bg;

    const W = window.innerWidth,
      H = window.innerHeight;
    this.ctx.fillStyle = bg;
    const overscan = 120;
    this.ctx.fillRect(-overscan, -overscan, W + overscan * 2, H + overscan * 2);
  }

  drawCount(text, alpha = 1) {
    if (!text || alpha <= 0) return;
    const { ctx } = this;
    const W = window.innerWidth;
    const H = window.innerHeight;
    const dim = this._phoneMode ? Math.max(W, H) : Math.min(W, H);
    const scale = this._phoneMode ? 0.38 : 0.92;
    const size = Math.max(140, dim * scale);

    ctx.save();
    const tint = lerpColor(this._bgCurrent, { r: 64, g: 157, b: 196 }, 0.6);
    ctx.globalAlpha = 0.1 * alpha;
    ctx.fillStyle = rgbStr(tint);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `700 ${Math.round(size)}px "Grandstander", sans-serif`;
    ctx.fillText(text, W * 0.5, H * (this._phoneMode ? 0.52 : 0.58));
    ctx.restore();
  }

  drawCluster(cluster, labeler = null) {
    for (const n of cluster.nodes) {
      const label = labeler ? labeler(n) : null;
      this._drawNode(n, label);
    }
  }

  _nodeColor(n) {
    const radius = n._useBaseColor && Number.isFinite(n.baseR) ? n.baseR : n.r;
    const idx = radiusToColorIdx(
      radius,
      this._minR,
      this._maxR,
      CIRCLE_COLORS.length,
    );
    return CIRCLE_COLORS[idx];
  }

  _drawNode(n, label) {
    const { ctx } = this;
    const color = this._nodeColor(n);

    ctx.save();
    ctx.translate(n.x, n.y);

    ctx.beginPath();
    ctx.arc(0, 0, n.r, 0, Math.PI * 2);
    ctx.fillStyle = rgbStr(color);
    ctx.fill();
    // No outline

    if (label && label.text && label.alpha > 0.001) {
      const fontSize = Math.max(10, n.r * 1.05);
      ctx.globalAlpha = Math.max(0, Math.min(1, label.alpha));
      ctx.fillStyle = "rgb(255,255,255)";
      ctx.font = `600 ${Math.round(fontSize)}px "Grandstander", sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label.text, 0, 1);
    }

    ctx.restore();
  }

  drawPop(p) {
    const { ctx } = this;
    const t = Math.max(0, Math.min(1, p.age / p.duration));
    const alpha = 1 - t;
    const r = p.r + t * (p.r * 1.6);

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = "rgb(77,168,207)";
    ctx.lineWidth = Math.max(1, p.r * 0.12);
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  drawTraveler(t) {
    const { ctx } = this;
    const color = this._nodeColor(t.node);

    ctx.save();
    ctx.translate(t.x, t.y);

    // Shadow
    ctx.beginPath();
    ctx.arc(2, 2, t.node.r, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(0,0,0,0.12)";
    ctx.fill();

    // Circle
    ctx.beginPath();
    ctx.arc(0, 0, t.node.r, 0, Math.PI * 2);
    ctx.fillStyle = rgbStr(color);
    ctx.fill();
    // No outline

    ctx.restore();
  }
}
