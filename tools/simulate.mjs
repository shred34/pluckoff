import { Cluster } from "../src/cluster.js";

const RUNS = 1000;
const VIEW_W = 1200;
const VIEW_H = 800;

const MIN_R = 5;
const MAX_R = 30;
const SCREEN_MARGIN = 36;
const CHAIN_STEPS = 4;
const RANDOM_NEAR_CHOICES = 3;
const MIN_NO_RESOLVE_CLICKS = 3;
const MAX_NO_RESOLVE_CLICKS = 12;
const SIZE_RULES = [
  { max: 0.25, number: 6 },
  { max: 0.5, number: 5 },
  { max: 0.75, number: 4 },
  { max: 1.01, number: 3 },
];

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function radiusToNoteIdx(r, minR, maxR, octave = 2) {
  const rr = Number.isFinite(r) ? r : minR;
  const mn = Number.isFinite(minR) ? minR : 1;
  const mx = Number.isFinite(maxR) ? maxR : mn + 1;
  const oc = clamp(Math.round(Number.isFinite(octave) ? octave : 2), 0, 4);
  const denom = Math.max(0.001, mx - mn + 0.001);
  const raw = (rr - mn) / denom;
  const u = clamp(raw, 0, 1);
  const t = 1 - Math.pow(u, 0.65);
  return clamp(oc * 5 + Math.round(t * 4), 0, 24);
}

function numberForRadius(r) {
  const range = Math.max(1, MAX_R - MIN_R);
  const t = Math.max(0, Math.min(1, (r - MIN_R) / range));
  for (const rule of SIZE_RULES) {
    if (t <= rule.max) return rule.number;
  }
  return 3;
}

function computeLayoutRect(viewW, viewH) {
  const pad = SCREEN_MARGIN;
  return {
    x: pad,
    y: pad,
    w: Math.max(120, viewW - pad * 2),
    h: Math.max(120, viewH - pad * 2),
  };
}

function buildWorld() {
  const clusters = [];
  const layoutRect = computeLayoutRect(VIEW_W, VIEW_H);
  const cols = 3;
  const rows = 3;
  const cellW = layoutRect.w / cols;
  const cellH = layoutRect.h / rows;
  const clusterR = Math.min(cellW, cellH) * 0.32;
  const octaves = [4, 3, 4, 3, 2, 3, 1, 0, 1];

  const MAX_JITTER = 0.4;
  const MIN_GAP = 6;

  function layoutScore(positions) {
    const byRow = [[], [], []];
    const byCol = [[], [], []];
    for (const p of positions) {
      byRow[p.row].push(p.y);
      byCol[p.col].push(p.x);
    }
    let score = 0;
    for (const ys of byRow) {
      const mean = ys.reduce((a, b) => a + b, 0) / ys.length;
      for (const y of ys) score += Math.abs(y - mean);
    }
    for (const xs of byCol) {
      const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
      for (const x of xs) score += Math.abs(x - mean);
    }
    return score;
  }

  function tryGenerateLayout() {
    const positions = [];
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        let placed = false;
        for (let tries = 0; tries < 60; tries++) {
          const jx = (Math.random() * 2 - 1) * MAX_JITTER;
          const jy = (Math.random() * 2 - 1) * MAX_JITTER;
          const x = layoutRect.x + cellW * (col + 0.5 + jx);
          const y = layoutRect.y + cellH * (row + 0.5 + jy);
          let fits = true;
          for (const p of positions) {
            if (Math.hypot(x - p.x, y - p.y) < 2 * clusterR + MIN_GAP) {
              fits = false;
              break;
            }
          }
          if (fits) {
            positions.push({ x, y, row, col });
            placed = true;
            break;
          }
        }
        if (!placed) return null;
      }
    }
    return positions;
  }

  let bestLayout = null;
  let bestScore = -Infinity;
  for (let attempt = 0; attempt < 30 && !bestLayout; attempt++) {
    const candidate = tryGenerateLayout();
    if (candidate) {
      bestLayout = candidate;
      bestScore = layoutScore(candidate);
    }
  }
  for (let attempt = 0; attempt < 10; attempt++) {
    const candidate = tryGenerateLayout();
    if (!candidate) continue;
    const score = layoutScore(candidate);
    if (score > bestScore) {
      bestLayout = candidate;
      bestScore = score;
    }
  }

  if (!bestLayout) {
    bestLayout = [];
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        bestLayout.push({
          x: layoutRect.x + cellW * (col + 0.5),
          y: layoutRect.y + cellH * (row + 0.5),
          row,
          col,
        });
      }
    }
  }

  for (let idx = 0; idx < bestLayout.length; idx++) {
    const p = bestLayout[idx];
    clusters.push(
      new Cluster({
        x: p.x,
        y: p.y,
        radius: clusterR,
        index: idx,
        octave: octaves[idx],
        minR: MIN_R,
        maxR: MAX_R,
      }),
    );
  }

  return clusters;
}

function totalNodes(clusters) {
  let count = 0;
  for (const c of clusters) count += c.nodes.length;
  return count;
}

function currentNoResolveLimit(currentCount, maxCircles) {
  if (!maxCircles) return MAX_NO_RESOLVE_CLICKS;
  const ratio = Math.max(0, Math.min(1, currentCount / maxCircles));
  return Math.round(
    MIN_NO_RESOLVE_CLICKS +
      (MAX_NO_RESOLVE_CLICKS - MIN_NO_RESOLVE_CLICKS) * ratio,
  );
}

function isClusterResolvable(c) {
  if (!c.nodes.length) return false;
  const num = numberForRadius(c.nodes[0].r);
  for (const n of c.nodes) {
    if (numberForRadius(n.r) !== num) return false;
  }
  return c.nodes.length === num;
}

function isClusterPotential(c) {
  if (!c.nodes.length) return false;
  const buckets = new Map();
  for (const rule of SIZE_RULES) buckets.set(rule.number, 0);
  for (const n of c.nodes) {
    const num = numberForRadius(n.r);
    buckets.set(num, buckets.get(num) + 1);
  }
  for (const [num, count] of buckets.entries()) {
    if (count >= num) return true;
  }
  return false;
}

function hasResolvableCluster(clusters) {
  for (const c of clusters) if (isClusterResolvable(c)) return true;
  return false;
}

function hasPotentialCluster(clusters) {
  for (const c of clusters) if (isClusterPotential(c)) return true;
  return false;
}

function getTargetCandidates(clusters, from, excludeClusterIndex = null) {
  const pool = clusters.filter(
    (c) => c !== from && c.index !== excludeClusterIndex,
  );
  if (!pool.length) return [];
  const byDistance = [...pool].sort(
    (a, b) =>
      Math.hypot(a.x - from.x, a.y - from.y) -
      Math.hypot(b.x - from.x, b.y - from.y),
  );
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

function pickNextDeparture(
  clusters,
  fromCluster,
  excludeNode,
  excludeClusterIndices,
) {
  const pool = fromCluster.nodes.filter((n) => n !== excludeNode);
  if (!pool.length) return null;

  const excludeSet = new Set(
    (excludeClusterIndices || []).filter((i) => i != null),
  );
  let otherClusters = clusters.filter(
    (c) => c !== fromCluster && !excludeSet.has(c.index),
  );
  if (!otherClusters.length) {
    const immediateOrigin = excludeClusterIndices?.[0];
    otherClusters = clusters.filter(
      (c) => c !== fromCluster && c.index !== immediateOrigin,
    );
  }
  if (!otherClusters.length) return null;

  let maxRim = 1;
  for (const n of pool) {
    const d = Math.hypot(n.x - fromCluster.x, n.y - fromCluster.y);
    if (d > maxRim) maxRim = d;
  }

  let maxNearDist = 1;
  const nodeScores = pool.map((n) => {
    const rimDist = Math.hypot(n.x - fromCluster.x, n.y - fromCluster.y);
    const rimScore = rimDist / maxRim;

    let bestCluster = null;
    let bestD = Infinity;
    for (const oc of otherClusters) {
      const d = Math.hypot(n.x - oc.x, n.y - oc.y);
      if (d < bestD) {
        bestD = d;
        bestCluster = oc;
      }
    }
    if (bestD > maxNearDist) maxNearDist = bestD;

    return { node: n, target: bestCluster, nearDist: bestD, rimScore };
  });

  for (const c of nodeScores) {
    const proximityScore = 1 - c.nearDist / maxNearDist;
    c.score = proximityScore * 2.0 + c.rimScore * 1.0;
  }

  nodeScores.sort((a, b) => b.score - a.score);
  const top = nodeScores.slice(0, Math.min(3, nodeScores.length));
  const weights = top.map((c) => Math.max(0.01, c.score) ** 2);
  const totalW = weights.reduce((a, b) => a + b, 0);
  let r = Math.random() * totalW;
  let picked = top[0];
  for (let i = 0; i < top.length; i++) {
    r -= weights[i];
    if (r <= 0) {
      picked = top[i];
      break;
    }
  }

  return { node: picked.node, target: picked.target };
}

function launch(clusters, node, from, to, hopsLeft, clusterHistory) {
  const reservation = to.reservePlacementNearSource(node.r, node.x, node.y, {
    x: to.x - from.x,
    y: to.y - from.y,
  });
  if (!reservation) return false;

  from.removeNode(node);
  const noteIdx = radiusToNoteIdx(node.r, MIN_R, MAX_R, to.octave);
  to.receiveNode(
    node,
    noteIdx,
    { x: to.x - from.x, y: to.y - from.y },
    reservation,
    reservation.id,
  );

  const remaining = (hopsLeft ?? 1) - 1;
  if (remaining <= 0) return true;

  const prevIndex = from?.index;
  const priorHistory = clusterHistory || [];
  const nextHistory =
    prevIndex != null ? [prevIndex, ...priorHistory].slice(0, 2) : priorHistory;

  const pick = pickNextDeparture(clusters, to, node, nextHistory);
  if (!pick) return true;
  return launch(clusters, pick.node, to, pick.target, remaining, nextHistory);
}

function launchToAnyTarget(
  clusters,
  node,
  from,
  hopsLeft,
  excludeClusterIndex = null,
) {
  const candidates = getTargetCandidates(clusters, from, excludeClusterIndex);
  for (const target of candidates) {
    const ok = launch(clusters, node, from, target, hopsLeft, []);
    if (ok) return target;
  }
  return null;
}

function resolvePops(clusters) {
  let popped = 0;
  for (const c of clusters) {
    if (!c.nodes.length) continue;
    let num = numberForRadius(c.nodes[0].r);
    for (const n of c.nodes) {
      if (numberForRadius(n.r) !== num) {
        num = null;
        break;
      }
    }
    if (!num) continue;
    if (c.nodes.length !== num) continue;
    popped += c.nodes.length;
    c.nodes = [];
  }
  return popped;
}

function simulateRun() {
  const clusters = buildWorld();
  const maxCircles = totalNodes(clusters);
  let currentCount = maxCircles;
  let noResolveClicks = 0;
  const maxClicks = 5000;

  for (let click = 0; click < maxClicks; click++) {
    if (currentCount === 0) return { finished: true, clicks: click };

    const resolvable = hasResolvableCluster(clusters);
    const potential = hasPotentialCluster(clusters);

    if (!potential) {
      noResolveClicks += 1;
      if (noResolveClicks >= currentNoResolveLimit(currentCount, maxCircles)) {
        return { finished: false, clicks: click };
      }
    } else if (resolvable) {
      noResolveClicks = 0;
    }

    const allNodes = [];
    for (const c of clusters) {
      for (const n of c.nodes) allNodes.push({ cluster: c, node: n });
    }
    if (!allNodes.length) return { finished: true, clicks: click };
    const pick = allNodes[Math.floor(Math.random() * allNodes.length)];

    launchToAnyTarget(clusters, pick.node, pick.cluster, CHAIN_STEPS, null);
    resolvePops(clusters);
    currentCount = totalNodes(clusters);
  }

  return { finished: currentCount === 0, clicks: maxClicks };
}

let wins = 0;
let totalClicks = 0;
for (let i = 0; i < RUNS; i++) {
  const res = simulateRun();
  if (res.finished) wins += 1;
  totalClicks += res.clicks;
}

const winRate = (wins / RUNS) * 100;
const avgClicks = totalClicks / RUNS;

console.log(`Runs: ${RUNS}`);
console.log(`Wins: ${wins}`);
console.log(`Win rate: ${winRate.toFixed(2)}%`);
console.log(`Avg clicks: ${avgClicks.toFixed(1)}`);
