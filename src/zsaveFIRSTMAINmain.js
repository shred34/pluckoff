import { Cluster } from "./cluster.js";
import { Traveler } from "./traveler.js";
import { InputManager } from "./input.js";
import { Renderer } from "./renderer.js";
import {
  playNote,
  playImpact,
  noteToFreq,
  radiusToNoteIdx,
  resume,
} from "./audio.js";

// ── Bootstrap ──────────────────────────────────────────────────────────────
const canvas = document.getElementById("canvas");
const renderer = new Renderer(canvas);
const input = new InputManager(canvas);

renderer.resize();
window.addEventListener("resize", () => {
  renderer.resize();
  remapWorld(computeLayoutRect());
});

// ── Constants ──────────────────────────────────────────────────────────────
const MIN_R = 5;
const MAX_R = 30;
const SCREEN_MARGIN = 36;
const CHAIN_STEPS = 4;
const RANDOM_NEAR_CHOICES = 3;

// ── State ──────────────────────────────────────────────────────────────────
let clusters = [];
let travelers = [];
let layoutRect = null;

// Compute the safe rectangle where clusters are allowed to live.
function computeLayoutRect(
  viewportWidth = window.innerWidth,
  viewportHeight = window.innerHeight,
) {
  const pad = SCREEN_MARGIN;
  return {
    x: pad,
    y: pad,
    w: Math.max(120, viewportWidth - pad * 2),
    h: Math.max(120, viewportHeight - pad * 2),
  };
}

function makeMapper(fromRect, toRect) {
  const scaleX = fromRect.w > 0 ? toRect.w / fromRect.w : 1;
  const scaleY = fromRect.h > 0 ? toRect.h / fromRect.h : 1;
  const radiusScale = Math.min(scaleX, scaleY);

  const mapPoint = (worldX, worldY) => ({
    x: toRect.x + (worldX - fromRect.x) * scaleX,
    y: toRect.y + (worldY - fromRect.y) * scaleY,
  });

  return { mapPoint, radiusScale };
}

// Keep current world state on resize (no rebuild), only remap coordinates.
function remapWorld(toRect) {
  if (!layoutRect) {
    layoutRect = toRect;
    return;
  }

  const { mapPoint, radiusScale } = makeMapper(layoutRect, toRect);

  for (const cluster of clusters) cluster.remap(mapPoint, radiusScale);

  for (const traveler of travelers) {
    const mappedCurrent = mapPoint(traveler.x, traveler.y);
    traveler.x = mappedCurrent.x;
    traveler.y = mappedCurrent.y;

    const mappedStart = mapPoint(traveler.startX, traveler.startY);
    traveler.startX = mappedStart.x;
    traveler.startY = mappedStart.y;

    const mappedTarget = mapPoint(traveler.targetX, traveler.targetY);
    traveler.targetX = mappedTarget.x;
    traveler.targetY = mappedTarget.y;

    const mappedControl = mapPoint(traveler.controlX, traveler.controlY);
    traveler.controlX = mappedControl.x;
    traveler.controlY = mappedControl.y;

    if (traveler.landing) {
      const mappedLanding = mapPoint(traveler.landing.x, traveler.landing.y);
      traveler.landing = { x: mappedLanding.x, y: mappedLanding.y };
    }

    if (traveler.node)
      traveler.node.r = Math.max(MIN_R, traveler.node.r * radiusScale);
    traveler.totalDist =
      Math.hypot(
        traveler.targetX - traveler.startX,
        traveler.targetY - traveler.startY,
      ) || 1;
  }

  layoutRect = toRect;
}

// ── 3×3 responsive grid ───────────────────────────────────────────────────
function buildWorld() {
  clusters = [];
  travelers = [];

  layoutRect = computeLayoutRect();
  const cols = 3;
  const rows = 3;
  const cellW = layoutRect.w / cols;
  const cellH = layoutRect.h / rows;
  const clusterR = Math.min(cellW, cellH) * 0.32;

  // Octave by row: top = high (4), bottom = low (0)
  const octaves = [4, 3, 4, 3, 2, 3, 1, 0, 1];

  let idx = 0;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      clusters.push(
        new Cluster({
          x: layoutRect.x + cellW * (col + 0.5),
          y: layoutRect.y + cellH * (row + 0.5),
          radius: clusterR,
          index: idx,
          octave: octaves[idx],
          minR: MIN_R,
          maxR: MAX_R,
        }),
      );
      idx++;
    }
  }
}

buildWorld();

// ── Travel logic ───────────────────────────────────────────────────────────
// Candidate targets sorted by distance.
function getTargetCandidates(from, excludeClusterIndex = null) {
  const pool = clusters.filter(
    (c) => c !== from && c.index !== excludeClusterIndex,
  );
  if (!pool.length) return [];

  const byDistance = [...pool].sort(
    (a, b) =>
      Math.hypot(a.x - from.x, a.y - from.y) -
      Math.hypot(b.x - from.x, b.y - from.y),
  );

  // Keep choices local: shuffle only inside the first nearest groups.
  const nearCount = Math.max(
    1,
    Math.min(RANDOM_NEAR_CHOICES, byDistance.length),
  );
  const near = byDistance.slice(0, nearCount);
  const far = byDistance.slice(nearCount);

  for (let i = near.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [near[i], near[j]] = [near[j], near[i]];
  }

  return near.concat(far);
}

function launch(node, from, to, hopsLeft = 1) {
  // Reserve a landing spot before departure to avoid surprises at arrival.
  const reservation = to.reservePlacementNearSource(node.r, node.x, node.y, {
    x: to.x - from.x,
    y: to.y - from.y,
  });
  if (!reservation) return false;

  const landing = { x: reservation.x, y: reservation.y };
  from.removeNode(node);

  const dist = Math.hypot(to.x - node.x, to.y - node.y);
  const energy = 0.5;
  const freq = noteToFreq(node.noteIdx);
  playNote({
    freq: Number.isFinite(freq) ? freq : noteToFreq(12),
    energy,
    distance: dist,
  });

  travelers.push(
    new Traveler({
      node,
      from,
      to,
      hops: hopsLeft,
      landing,
      reservationId: reservation?.id ?? null,
      onArrive,
    }),
  );

  return true;
}

function launchToAnyTarget(
  node,
  from,
  hopsLeft = 1,
  excludeClusterIndex = null,
) {
  const candidates = getTargetCandidates(from, excludeClusterIndex);
  for (const target of candidates) {
    const ok = launch(node, from, target, hopsLeft);
    if (ok) return target;
  }

  return null;
}

function onArrive(t) {
  const { to, node } = t;

  const newNote = radiusToNoteIdx(node.r, MIN_R, MAX_R, to.octave);
  to.receiveNode(
    node,
    newNote,
    {
      x: to.x - t.from.x,
      y: to.y - t.from.y,
    },
    t.landing,
    t.reservationId,
  );

  playImpact({ freq: noteToFreq(newNote), energy: 0.45 });

  const remaining = (t.hops ?? 1) - 1;
  if (remaining <= 0) return;

  const targetCandidates = getTargetCandidates(to, t.from?.index ?? null);
  if (!targetCandidates.length) return;

  const target = targetCandidates[0];
  const directionToTargetX = target.x - to.x;
  const directionToTargetY = target.y - to.y;
  const nextNode =
    to.findOppositeNode(directionToTargetX, directionToTargetY, node) ||
    to.findMarginNode(node);
  if (!nextNode) return;

  launchToAnyTarget(nextNode, to, remaining, t.from?.index ?? null);
}

function findClickedNode(mx, my) {
  let bestCluster = null;
  let bestNode = null;
  let bestDepth = -Infinity;

  // Reverse order to match visual paint order (last drawn has priority).
  for (let ci = clusters.length - 1; ci >= 0; ci--) {
    const c = clusters[ci];
    for (let ni = c.nodes.length - 1; ni >= 0; ni--) {
      const n = c.nodes[ni];
      const d = Math.hypot(n.x - mx, n.y - my);
      const hitPad = 4;
      if (d > n.r + hitPad) continue;

      // Prefer deepest penetration so larger circles don't lose too easily.
      const depth = n.r + hitPad - d;
      if (depth > bestDepth) {
        bestDepth = depth;
        bestCluster = c;
        bestNode = n;
      }
    }
  }

  if (bestNode) return { cluster: bestCluster, node: bestNode };

  // Fallback: nearest node in a small radius, useful when circles move quickly.
  let nearCluster = null;
  let nearNode = null;
  let nearDist = Infinity;
  const NEAR_PAD = 10;
  for (let ci = clusters.length - 1; ci >= 0; ci--) {
    const c = clusters[ci];
    for (let ni = c.nodes.length - 1; ni >= 0; ni--) {
      const n = c.nodes[ni];
      const d = Math.hypot(n.x - mx, n.y - my);
      if (d <= n.r + NEAR_PAD && d < nearDist) {
        nearDist = d;
        nearCluster = c;
        nearNode = n;
      }
    }
  }

  if (nearNode) return { cluster: nearCluster, node: nearNode };

  return null;
}

// ── Input ──────────────────────────────────────────────────────────────────
function handleInput() {
  const mx = input.x,
    my = input.y;

  if (input.justPressed) {
    resume();

    const hit = findClickedNode(mx, my);
    if (!hit) return;

    const { cluster, node } = hit;
    launchToAnyTarget(node, cluster, CHAIN_STEPS, null);
  }
}

// ── Loop ───────────────────────────────────────────────────────────────────
let lastTs = null;

function loop(ts) {
  const dt = lastTs != null ? Math.min((ts - lastTs) / 1000, 0.05) : 0.016;
  lastTs = ts;

  handleInput();
  input.update(dt);

  for (const c of clusters) c.update(dt);

  travelers = travelers.filter((t) => !t.done);
  for (const t of travelers) t.update(dt);

  renderer.clear();
  for (const c of clusters) renderer.drawCluster(c);
  for (const t of travelers) renderer.drawTraveler(t);

  requestAnimationFrame(loop);
}

requestAnimationFrame(loop);
