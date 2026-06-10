import { packCircles } from "./packing.js";
import { radiusToNoteIdx } from "./audio.js";

export class Node {
  constructor({ x, y, r, noteIdx }) {
    this.x = x;
    this.y = y;
    this.r = r;
    this.noteIdx = noteIdx;
  }
}

export class Cluster {
  constructor({ x, y, radius, index, octave, minR, maxR }) {
    this.x = x;
    this.y = y;
    this.radius = radius;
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
    // Build one static packed group at start.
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
          noteIdx: radiusToNoteIdx(p.r, this.minR, this.maxR, this.octave),
        }),
    );
  }

  update(dt) {
    if (!this.nodes.length) return;

    // Gentle attraction to center so groups close back up when a node leaves.
    const pull = Math.min(1, dt * 2.0);
    for (const n of this.nodes) {
      n.x += (this.x - n.x) * pull;
      n.y += (this.y - n.y) * pull;
      this._clampInside(n);
    }

    // Resolve overlaps so circles stay compact and do not overlap.
    for (let pass = 0; pass < 3; pass++) {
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
          this._clampInside(a);
          this._clampInside(b);
        }
      }
    }
  }

  removeNode(node) {
    // Called when a circle starts traveling to another group.
    const i = this.nodes.indexOf(node);
    if (i !== -1) this.nodes.splice(i, 1);
  }

  findMarginNode(exclude = null) {
    // Fallback ejection: pick a circle close to the outside rim.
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

  // Prefer the circle that faces a given direction and is near the rim.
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
      const rim = vm / Math.max(1, this.radius - n.r);
      const score = align * 2.1 + rim;
      if (score > bestScore) {
        bestScore = score;
        best = n;
      }
    }
    return best;
  }

  // Find a valid place for an arriving circle (near edge, no overlap).
  findPlacement(r, incoming = null) {
    let prefX = 1;
    let prefY = 0;
    if (incoming && (incoming.x !== 0 || incoming.y !== 0)) {
      const m = Math.hypot(incoming.x, incoming.y) || 1;
      prefX = -incoming.x / m;
      prefY = -incoming.y / m;
    }

    const baseA = Math.atan2(prefY, prefX);
    const rim = Math.max(r + 1, this.radius - r - 1);
    const candidates = [];

    // Outer ring first (entry side preferred).
    for (let i = 0; i < 56; i++) {
      const a = baseA + ((i / 56) * Math.PI * 2 - Math.PI);
      candidates.push({
        x: this.x + Math.cos(a) * rim,
        y: this.y + Math.sin(a) * rim,
      });
    }

    // Tangent to one circle.
    for (const n of this.nodes) {
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2;
        candidates.push({
          x: n.x + Math.cos(a) * (n.r + r),
          y: n.y + Math.sin(a) * (n.r + r),
        });
      }
    }

    // Tangent to two circles (cell-like compact placement).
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
      if (!this._inside(c.x, c.y, r)) continue;
      if (!this._fits(c.x, c.y, r)) continue;

      const vx = c.x - this.x;
      const vy = c.y - this.y;
      const vm = Math.hypot(vx, vy) || 1;
      const align = (vx * prefX + vy * prefY) / vm;
      const edge = vm / Math.max(1, this.radius - r);
      const touches = this._touches(c.x, c.y, r);
      const score = touches * 4.5 + edge * 1.6 + align * 1.2;
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }

    if (best) return best;

    // Extra fallback: random inside search to keep click-to-launch responsive.
    for (let i = 0; i < 260; i++) {
      const a = Math.random() * Math.PI * 2;
      const d = Math.sqrt(Math.random()) * Math.max(0, this.radius - r - 1);
      const x = this.x + Math.cos(a) * d;
      const y = this.y + Math.sin(a) * d;
      if (!this._inside(x, y, r)) continue;
      if (!this._fits(x, y, r)) continue;
      return { x, y };
    }

    return null;
  }

  reservePlacement(r, incoming = null) {
    let pos = this.findPlacement(r, incoming);

    // Guaranteed fallback: reserve a rim slot even if cluster is dense.
    if (!pos) {
      let prefX = 1;
      let prefY = 0;
      if (incoming && (incoming.x !== 0 || incoming.y !== 0)) {
        const m = Math.hypot(incoming.x, incoming.y) || 1;
        prefX = -incoming.x / m;
        prefY = -incoming.y / m;
      }

      const baseA = Math.atan2(prefY, prefX);
      const rr = Math.max(r + 1, this.radius - r - 1);
      for (let i = 0; i < 48; i++) {
        const a = baseA + ((i / 48) * Math.PI * 2 - Math.PI);
        const x = this.x + Math.cos(a) * rr;
        const y = this.y + Math.sin(a) * rr;
        if (this._inside(x, y, r)) {
          pos = { x, y };
          break;
        }
      }
    }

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
    const rr = Math.max(r + 1, this.radius - r - 1);
    return {
      x: this.x + (dx / d) * rr,
      y: this.y + (dy / d) * rr,
    };
  }

  reservePlacementNearSource(r, sx, sy, incoming = null) {
    // Reserve the nearest entry-side slot before travel starts.
    const near = this._entryPointForSource(r, sx, sy);
    let pos = null;

    if (
      near &&
      this._inside(near.x, near.y, r) &&
      this._fits(near.x, near.y, r)
    ) {
      pos = near;
    }

    if (!pos && near) {
      pos = this._findNearbyOpen(near.x, near.y, r);
    }

    // Keep target on the nearest entry side even in dense clusters.
    if (!pos && near && this._inside(near.x, near.y, r)) {
      pos = near;
    }

    // Last fallback: use incoming side rim point (still near-side by direction).
    if (!pos && incoming && (incoming.x !== 0 || incoming.y !== 0)) {
      const m = Math.hypot(incoming.x, incoming.y) || 1;
      const rr = Math.max(r + 1, this.radius - r - 1);
      const x = this.x - (incoming.x / m) * rr;
      const y = this.y - (incoming.y / m) * rr;
      if (this._inside(x, y, r)) pos = { x, y };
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
    if (!this._inside(slot.x, slot.y, r)) return null;
    if (!this._fits(slot.x, slot.y, r)) return null;
    return { x: slot.x, y: slot.y };
  }

  _findNearbyOpen(x, y, r) {
    for (let ring = 0; ring < 8; ring++) {
      const rr = ring * Math.max(2, r * 0.35);
      const samples = 24 + ring * 6;
      for (let i = 0; i < samples; i++) {
        const a = (i / samples) * Math.PI * 2;
        const px = x + Math.cos(a) * rr;
        const py = y + Math.sin(a) * rr;
        if (!this._inside(px, py, r)) continue;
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
    // Attach the traveler to this group when it reaches its target.
    node.noteIdx = newNoteIdx;

    let pos = null;
    pos = this._consumeReservation(reservationId, node.r);

    if (
      !pos &&
      preferredPlacement &&
      this._inside(preferredPlacement.x, preferredPlacement.y, node.r)
    ) {
      // Keep one coherent trajectory: arrival keeps its predicted near-side point.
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

    // Dense fallback: scan rings to guarantee non-overlap.
    if (!pos) {
      const m = Math.hypot(node.x - this.x, node.y - this.y) || 1;
      const ux = (node.x - this.x) / m;
      const uy = (node.y - this.y) / m;
      for (let k = 0; k < 14 && !pos; k++) {
        const rr = Math.max(
          node.r + 1,
          this.radius - node.r - 1 - k * node.r * 0.35,
        );
        for (let i = 0; i < 48; i++) {
          const a = Math.atan2(uy, ux) + ((i / 48) * Math.PI * 2 - Math.PI);
          const x = this.x + Math.cos(a) * rr;
          const y = this.y + Math.sin(a) * rr;
          if (this._inside(x, y, node.r) && this._fits(x, y, node.r)) {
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

  _inside(x, y, r) {
    return Math.hypot(x - this.x, y - this.y) + r <= this.radius + 0.5;
  }

  _clampInside(n) {
    const dx = n.x - this.x;
    const dy = n.y - this.y;
    const d = Math.hypot(dx, dy) || 1;
    const maxD = Math.max(0, this.radius - n.r - 0.4);
    if (d <= maxD) return;
    const s = maxD / d;
    n.x = this.x + dx * s;
    n.y = this.y + dy * s;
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

  remap(mapPoint, scaleR) {
    const c = mapPoint(this.x, this.y);
    this.x = c.x;
    this.y = c.y;
    this.radius = Math.max(this.minR * 2, this.radius * scaleR);

    for (const n of this.nodes) {
      const p = mapPoint(n.x, n.y);
      n.x = p.x;
      n.y = p.y;
      n.r = Math.max(this.minR, n.r * scaleR);
      this._clampInside(n);
    }

    for (const s of this.reserved) {
      const p = mapPoint(s.x, s.y);
      s.x = p.x;
      s.y = p.y;
      s.r = Math.max(this.minR, s.r * scaleR);
    }
  }
}
