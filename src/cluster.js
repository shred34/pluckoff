import { packCircles } from "./packing.js";
import { radiusToNoteIdx } from "./audio.js";

export class Node {
  constructor({ x, y, r, noteIdx, baseR }) {
    this.x = x;
    this.y = y;
    this.r = r;
    this.baseR = Number.isFinite(baseR) ? baseR : r;
    this.noteIdx = noteIdx;
  }
}

export class Cluster {
  constructor({ x, y, radius, index, octave, minR, maxR }) {
    this.x = x;
    this.y = y;
    // `radius` is now a *suggested compactness*, not a hard cage.
    // Nodes are attracted toward (x, y) but the group can grow beyond it
    // when it has too many nodes — tangency is never broken.
    this.radius = radius;
    this.baseRadius = radius;
    this.index = index;
    this.octave = octave;
    this.minR = minR;
    this.maxR = maxR;
    this.nodes = [];
    this.reserved = [];
    this._nextReservationId = 1;
    this._build();
  }

  _build() {
    const packed = packCircles({
      cx: this.x,
      cy: this.y,
      cr: this.radius,
      count: Math.floor(11 + Math.random() * 7),
      seed: this.index * 137 + 1,
    });

    this.nodes = packed.map(
      (p) =>
        new Node({
          x: p.x,
          y: p.y,
          r: p.r,
          baseR: p.r,
          noteIdx: radiusToNoteIdx(p.r, this.minR, this.maxR, this.octave),
        }),
    );
  }

  update(dt) {
    if (!this.nodes.length) return;

    // Adaptive attraction: stronger when the group fits in its suggested
    // radius, softer when it has grown. Prevents oscillation between
    // attraction and tangent-repulsion when the group is large.
    let spreadSum = 0;
    for (const n of this.nodes) {
      spreadSum += Math.hypot(n.x - this.x, n.y - this.y);
    }
    const avgSpread = spreadSum / this.nodes.length;
    const spreadRatio = avgSpread / Math.max(1, this.radius);
    const pullStrength = 2.0 / (1 + Math.max(0, spreadRatio - 1) * 1.5);

    const pull = Math.min(1, dt * pullStrength);
    for (const n of this.nodes) {
      n.x += (this.x - n.x) * pull;
      n.y += (this.y - n.y) * pull;
    }

    // Tangent resolution — the only hard constraint on positions.
    // Multiple passes so no overlap survives within this cluster.
    for (let pass = 0; pass < 6; pass++) {
      for (let i = 0; i < this.nodes.length; i++) {
        for (let j = i + 1; j < this.nodes.length; j++) {
          const a = this.nodes[i];
          const b = this.nodes[j];
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let d = Math.hypot(dx, dy);
          const minD = a.r + b.r + 0.2;
          if (d >= minD) continue;

          if (d < 0.0001) {
            const ang = Math.random() * Math.PI * 2;
            dx = Math.cos(ang);
            dy = Math.sin(ang);
            d = 1;
          }

          const nx = dx / d;
          const ny = dy / d;
          const push = (minD - d) * 0.5;
          a.x -= nx * push;
          a.y -= ny * push;
          b.x += nx * push;
          b.y += ny * push;
        }
      }
    }
  }

  removeNode(node) {
    const i = this.nodes.indexOf(node);
    if (i !== -1) this.nodes.splice(i, 1);
  }

  findMarginNode(exclude = null) {
    const pool = this.nodes.filter((n) => n !== exclude);
    if (!pool.length) return null;

    let best = null;
    let bestScore = -Infinity;
    for (const n of pool) {
      const score = Math.hypot(n.x - this.x, n.y - this.y);
      if (score > bestScore) {
        bestScore = score;
        best = n;
      }
    }
    return best;
  }

  findOppositeNode(dirX, dirY, exclude = null) {
    const pool = this.nodes.filter((n) => n !== exclude);
    if (!pool.length) return null;

    const m = Math.hypot(dirX, dirY) || 1;
    const ux = dirX / m;
    const uy = dirY / m;

    let best = null;
    let bestScore = -Infinity;
    for (const n of pool) {
      const vx = n.x - this.x;
      const vy = n.y - this.y;
      const vm = Math.hypot(vx, vy) || 1;
      const align = (vx * ux + vy * uy) / vm;
      const rim = vm;
      const score = align * 2.1 + rim * 0.02;
      if (score > bestScore) {
        bestScore = score;
        best = n;
      }
    }
    return best;
  }

  // How far the group currently reaches from the anchor.
  // Used to place newcomers tangent on the *current* outer rim
  // rather than forcing them into a fixed cage.
  _effectiveRadius(extraR = 0) {
    let rmax = this.radius;
    for (const n of this.nodes) {
      const d = Math.hypot(n.x - this.x, n.y - this.y) + n.r;
      if (d > rmax) rmax = d;
    }
    return rmax + extraR;
  }

  // Placement is no longer constrained to `_inside`. The group grows.
  // Tangency is still enforced via `_fits`.
  findPlacement(r, incoming = null) {
    let prefX = 1;
    let prefY = 0;
    if (incoming && (incoming.x !== 0 || incoming.y !== 0)) {
      const m = Math.hypot(incoming.x, incoming.y) || 1;
      prefX = -incoming.x / m;
      prefY = -incoming.y / m;
    }

    const baseA = Math.atan2(prefY, prefX);
    const effR = this._effectiveRadius(r + 1);
    const candidates = [];

    // Outer ring of the current group, entry side preferred.
    for (let i = 0; i < 64; i++) {
      const a = baseA + ((i / 64) * Math.PI * 2 - Math.PI);
      candidates.push({
        x: this.x + Math.cos(a) * effR,
        y: this.y + Math.sin(a) * effR,
      });
    }

    // Tangent to one existing circle.
    for (const n of this.nodes) {
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2;
        candidates.push({
          x: n.x + Math.cos(a) * (n.r + r),
          y: n.y + Math.sin(a) * (n.r + r),
        });
      }
    }

    // Tangent to two existing circles (compact packing).
    for (let i = 0; i < this.nodes.length; i++) {
      for (let j = i + 1; j < this.nodes.length; j++) {
        const a = this.nodes[i];
        const b = this.nodes[j];
        for (const p of this._intersections(
          a.x,
          a.y,
          a.r + r,
          b.x,
          b.y,
          b.r + r,
        )) {
          candidates.push(p);
        }
      }
    }

    let best = null;
    let bestScore = -Infinity;
    for (const c of candidates) {
      if (!this._fits(c.x, c.y, r)) continue;

      const vx = c.x - this.x;
      const vy = c.y - this.y;
      const vm = Math.hypot(vx, vy) || 1;
      const align = (vx * prefX + vy * prefY) / vm;
      const closeness = 1 / (1 + vm / Math.max(1, this.radius));
      const touches = this._touches(c.x, c.y, r);
      const score = touches * 4.5 + closeness * 1.6 + align * 1.2;
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }

    if (best) return best;

    // Fallback: sweep outward rings until something fits.
    for (let ring = 0; ring < 20; ring++) {
      const rr = effR + ring * r * 0.6;
      for (let i = 0; i < 72; i++) {
        const a = baseA + ((i / 72) * Math.PI * 2 - Math.PI);
        const x = this.x + Math.cos(a) * rr;
        const y = this.y + Math.sin(a) * rr;
        if (this._fits(x, y, r)) return { x, y };
      }
    }

    return null;
  }

  reservePlacement(r, incoming = null) {
    const pos = this.findPlacement(r, incoming);
    if (!pos) return null;
    const id = this._nextReservationId++;
    this.reserved.push({ id, x: pos.x, y: pos.y, r });
    return { id, x: pos.x, y: pos.y };
  }

  _entryPointForSource(r, sx, sy) {
    if (!Number.isFinite(sx) || !Number.isFinite(sy)) return null;
    const dx = sx - this.x;
    const dy = sy - this.y;
    const d = Math.hypot(dx, dy) || 1;
    // Place the entry point slightly *inside* the outer rim rather than
    // exactly on it. Without this, the traveler stops the moment it
    // grazes the edge of the group — visually it looks like it arrived
    // too early, before being "absorbed" by the cluster. Pulling the
    // target ~1 diameter inward makes the arrival feel like the circle
    // actually entered the group. `_findNearbyOpen` / `_fits` will still
    // relax this outward if the interior is already packed.
    const rr = Math.max(r, this._effectiveRadius(r + 1) - r * 2);
    return {
      x: this.x + (dx / d) * rr,
      y: this.y + (dy / d) * rr,
    };
  }

  reservePlacementNearSource(r, sx, sy, incoming = null) {
    const near = this._entryPointForSource(r, sx, sy);
    let pos = null;

    if (near && this._fits(near.x, near.y, r)) {
      pos = near;
    }

    if (!pos && near) {
      pos = this._findNearbyOpen(near.x, near.y, r);
    }

    if (!pos) {
      pos = this.findPlacement(r, incoming);
    }

    if (!pos) return null;

    const id = this._nextReservationId++;
    this.reserved.push({ id, x: pos.x, y: pos.y, r });
    return { id, x: pos.x, y: pos.y };
  }

  _consumeReservation(id, r) {
    if (id == null) return null;
    const i = this.reserved.findIndex((s) => s.id === id);
    if (i === -1) return null;
    const slot = this.reserved[i];
    this.reserved.splice(i, 1);
    if (!this._fits(slot.x, slot.y, r)) return null;
    return { x: slot.x, y: slot.y };
  }

  _findNearbyOpen(x, y, r) {
    for (let ring = 0; ring < 12; ring++) {
      const rr = ring * Math.max(2, r * 0.4);
      const samples = 24 + ring * 6;
      for (let i = 0; i < samples; i++) {
        const a = (i / samples) * Math.PI * 2;
        const px = x + Math.cos(a) * rr;
        const py = y + Math.sin(a) * rr;
        if (!this._fits(px, py, r)) continue;
        return { x: px, y: py };
      }
    }
    return null;
  }

  receiveNode(
    node,
    newNoteIdx,
    incoming = null,
    preferredPlacement = null,
    reservationId = null,
  ) {
    node.noteIdx = newNoteIdx;

    let pos = this._consumeReservation(reservationId, node.r);

    if (
      !pos &&
      preferredPlacement &&
      this._fits(preferredPlacement.x, preferredPlacement.y, node.r)
    ) {
      pos = preferredPlacement;
    }

    if (!pos && preferredPlacement) {
      pos = this._findNearbyOpen(
        preferredPlacement.x,
        preferredPlacement.y,
        node.r,
      );
    }

    if (!pos) pos = this.findPlacement(node.r, incoming);

    // Last resort: grow outward along the incoming direction.
    if (!pos) {
      const m = Math.hypot(node.x - this.x, node.y - this.y) || 1;
      const ux = (node.x - this.x) / m;
      const uy = (node.y - this.y) / m;
      const baseRr = this._effectiveRadius(node.r + 1);
      for (let k = 0; k < 20 && !pos; k++) {
        const rr = baseRr + k * node.r * 0.6;
        for (let i = 0; i < 72; i++) {
          const a = Math.atan2(uy, ux) + ((i / 72) * Math.PI * 2 - Math.PI);
          const x = this.x + Math.cos(a) * rr;
          const y = this.y + Math.sin(a) * rr;
          if (this._fits(x, y, node.r)) {
            pos = { x, y };
            break;
          }
        }
      }
    }

    if (!pos) pos = { x: node.x, y: node.y };

    this.nodes.push(node);
    node.x = pos.x;
    node.y = pos.y;

    return { position: pos };
  }

  _fits(x, y, r) {
    const EPS = 0.02;
    for (const o of this.nodes) {
      if (Math.hypot(x - o.x, y - o.y) < r + o.r + EPS) return false;
    }
    for (const s of this.reserved) {
      if (Math.hypot(x - s.x, y - s.y) < r + s.r + EPS) return false;
    }
    return true;
  }

  _touches(x, y, r) {
    let n = 0;
    for (const o of this.nodes) {
      if (Math.abs(Math.hypot(x - o.x, y - o.y) - (r + o.r)) < 2.1) n++;
    }
    return n;
  }

  _intersections(x0, y0, r0, x1, y1, r1) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const d = Math.hypot(dx, dy);
    if (d < 0.0001 || d > r0 + r1 || d < Math.abs(r0 - r1)) return [];

    const a = (r0 * r0 - r1 * r1 + d * d) / (2 * d);
    const h2 = r0 * r0 - a * a;
    if (h2 < 0) return [];

    const h = Math.sqrt(h2);
    const xm = x0 + (a * dx) / d;
    const ym = y0 + (a * dy) / d;
    const rx = (-dy * h) / d;
    const ry = (dx * h) / d;

    return [
      { x: xm + rx, y: ym + ry },
      { x: xm - rx, y: ym - ry },
    ];
  }

  containsPoint(px, py) {
    return Math.hypot(px - this.x, py - this.y) < this.radius + 8;
  }

  remap(mapPoint, scaleR, baseScale = 1) {
    const c = mapPoint(this.x, this.y);
    this.x = c.x;
    this.y = c.y;
    if (!Number.isFinite(this.baseRadius)) this.baseRadius = this.radius;
    this.radius = Math.max(this.minR * 2, this.baseRadius * baseScale);

    for (const n of this.nodes) {
      const p = mapPoint(n.x, n.y);
      n.x = p.x;
      n.y = p.y;
      if (!Number.isFinite(n.baseR)) {
        n.baseR = baseScale > 0 ? n.r / baseScale : n.r;
      }
      n.r = n.baseR * baseScale;
    }

    for (const s of this.reserved) {
      const p = mapPoint(s.x, s.y);
      s.x = p.x;
      s.y = p.y;
      if (!Number.isFinite(s.baseR)) {
        s.baseR = baseScale > 0 ? s.r / baseScale : s.r;
      }
      s.r = s.baseR * baseScale;
    }
  }
}
