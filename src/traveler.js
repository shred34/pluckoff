export class Traveler {
  constructor({
    node,
    from,
    to,
    hops = 1,
    landing = null,
    reservationId = null,
    speedScale = 1,
    onArrive,
  }) {
    this.node = node;
    this.from = from;
    this.to = to;
    this.hops = hops;
    this.landing = landing;
    this.reservationId = reservationId;
    this.onArrive = onArrive;
    this.done = false;

    this.x = node.x;
    this.y = node.y;
    this.startX = this.x;
    this.startY = this.y;

    const dirX = to.x - from.x;
    const dirY = to.y - from.y;
    const m = Math.hypot(dirX, dirY) || 1;
    const ux = dirX / m;
    const uy = dirY / m;

    if (landing) {
      this.targetX = landing.x;
      this.targetY = landing.y;
    } else {
      this.targetX = to.x - ux * Math.max(0, to.radius - node.r);
      this.targetY = to.y - uy * Math.max(0, to.radius - node.r);
    }

    this.totalDist =
      Math.hypot(this.targetX - this.startX, this.targetY - this.startY) || 1;
    this.progress = 0;

    // Constant speed — simple, realistic, no deceleration at arrival.
    this.baseSpeed = 260;
    this.speed =
      this.baseSpeed * (Number.isFinite(speedScale) ? speedScale : 1);
  }

  // Called each frame by main.js with the full list of clusters.
  // The traveler follows a straight line at constant speed and pushes
  // aside any circle it intersects along the way (its own cluster, the
  // destination cluster, and any cluster in between). The traveler
  // itself is NOT pushed back — it has right-of-way.
  update(dt, clusters) {
    if (this.done) return;

    this.progress += (this.speed * dt) / this.totalDist;
    const t = Math.min(1, this.progress);

    // Linear interpolation: constant velocity, no easing.
    this.x = this.startX + (this.targetX - this.startX) * t;
    this.y = this.startY + (this.targetY - this.startY) * t;

    // Viewport clamp.
    const pad = 8;
    const minX = pad + this.node.r;
    const minY = pad + this.node.r;
    const maxX = window.innerWidth - pad - this.node.r;
    const maxY = window.innerHeight - pad - this.node.r;
    this.x = Math.max(minX, Math.min(maxX, this.x));
    this.y = Math.max(minY, Math.min(maxY, this.y));

    // Push aside every circle the traveler is currently overlapping.
    // We iterate over all clusters so the traveler can carve a path
    // through its origin group, any cluster it flies through, and its
    // destination group. The traveler's own `this.node` was removed
    // from its origin at launch time, so we won't collide with ourselves.
    if (clusters) {
      for (const c of clusters) {
        for (const other of c.nodes) {
          const dx = other.x - this.x;
          const dy = other.y - this.y;
          const d = Math.hypot(dx, dy);
          const minD = this.node.r + other.r + 0.2;
          if (d >= minD) continue;

          // Degenerate case: exactly on top. Push along travel direction's
          // perpendicular so the other circle goes to the side.
          if (d < 0.0001) {
            const travelDx = this.targetX - this.startX;
            const travelDy = this.targetY - this.startY;
            const tm = Math.hypot(travelDx, travelDy) || 1;
            // Perpendicular to travel direction
            const px = -travelDy / tm;
            const py = travelDx / tm;
            other.x += px * minD;
            other.y += py * minD;
            continue;
          }

          // Asymmetric push: only `other` moves, the traveler keeps course.
          const nx = dx / d;
          const ny = dy / d;
          const push = minD - d;
          other.x += nx * push;
          other.y += ny * push;
        }
      }
    }

    if (t >= 1) {
      this.done = true;
      this.onArrive(this);
    }
  }
}
