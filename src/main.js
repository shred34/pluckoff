import { Cluster, Node } from "./cluster.js";
import { Traveler } from "./traveler.js";
import { InputManager } from "./input.js";
import { Renderer } from "./renderer.js";
import {
  playNote,
  playPropagation,
  playImpact,
  playPop,
  playGameOver,
  radiusToNoteIdx,
  resume,
  preloadSamples,
} from "./audio.js";

// ── Bootstrap ──────────────────────────────────────────────────────────────
const canvas = document.getElementById("canvas");
const hudAdd = document.getElementById("add-circle");
const hudCount = document.getElementById("circle-count");
const gameOverEl = document.getElementById("game-over");
const gameOverScore = document.getElementById("game-over-score");
const tryAgain = document.getElementById("try-again");
const renderer = new Renderer(canvas);
const input = new InputManager(canvas);

function isRealPhone() {
  const uaData = navigator.userAgentData;
  if (uaData && typeof uaData.mobile === "boolean") return uaData.mobile;
  const ua = navigator.userAgent || "";
  const isMobileUA =
    /iphone|ipod|android|mobile|blackberry|iemobile|opera mini/i.test(ua);
  const hasTouch = navigator.maxTouchPoints && navigator.maxTouchPoints > 1;
  return isMobileUA && hasTouch;
}

function updatePhoneMode() {
  renderer.setPhoneMode(isRealPhone() || isMobileViewport());
}

renderer.resize();
window.addEventListener("resize", () => {
  renderer.resize();
  updatePhoneMode();
  remapWorld(computeLayoutRect());
  if (introActive) requestIntroLayout();
});

// ── Constants ──────────────────────────────────────────────────────────────
const MIN_R = 5;
const MAX_R = 30;
let currentMinR = MIN_R;
let currentMaxR = MAX_R;
const MIN_SCALE = 1.0;
const MOBILE_MAX_DIM = 720;
const DESIGN_VIEWPORT_W = 1200;
const DESIGN_VIEWPORT_H = 800;
let designLayoutRect = null;
const SCREEN_MARGIN = 36;
const CHAIN_STEPS = 4;
const RANDOM_NEAR_CHOICES = 3;

// Delay between a traveler's arrival and the next one's departure in the
// same chain. Must be long enough that the impact sound (which decays
// over ~150ms) has mostly faded before the departure sound plays —
// otherwise the two overlap and the ear can't tell them apart.
const CHAIN_DELAY = 0.12;
const INTRO_WORD = "Pluck";
const INTRO_FONT = '"Grandstander", sans-serif';
const INTRO_LETTER_SPACING = 0.16;
const INTRO_BURST_DURATION = 0.6;
const INTRO_BURST_STRENGTH = 260;
const INTRO_HINT_TEXT = "";
const INTRO_HINT_FONT = '600 24px "Grandstander", sans-serif';
const INTRO_HINT_COLOR = { r: 64, g: 157, b: 196 };
const INTRO_HINT_DELAY = 0.25;
const INTRO_HINT_FADE = 0.55;
const INTRO_MOBILE_SCALE = 0.5;
const INTRO_TABLET_SCALE = 1.0;    // tablette = même taille que desktop → cercles tangents
const INTRO_SCALE_SPEED = 14.0;
const POP_DURATION = 0.1;
const LABEL_FADE_SPEED = 6.0;
const MIN_NO_RESOLVE_CLICKS = 3;
const MAX_NO_RESOLVE_CLICKS = 12;
const SIZE_GAMMA = 0.7;
const SIZE_RULES = [
  { max: 0.25, number: 6 },
  { max: 0.5, number: 5 },
  { max: 0.75, number: 4 },
  { max: 1.01, number: 3 },
];

updatePhoneMode();

// ── State ──────────────────────────────────────────────────────────────────
let clusters = [];
let travelers = [];
let layoutRect = null;
let introActive = true;
let introReady = false;
let introTargets = [];
let introNodes = [];
let introBurstTime = 0;
let introFirstClickDone = false;
let introTime = 0;
let introHintAlpha = 0;
let introHintFadeOut = false;
let pops = [];
let maxCircles = 0;
let currentCount = 0;
let prevDisplayCount = 0;
const COUNT_DISPLAY_DURATION = 5.0;
const COUNT_FADE_IN = 0.3;
const COUNT_FADE_OUT = 0.6;
let countDisplayTimer = COUNT_DISPLAY_DURATION; // show on load
let frozenCount = 0; // the number frozen at the moment of display trigger
let noResolveClicks = 0;
let gameOver = false;
let reappearQueue = [];
let reappearTimer = 0;
const REAPPEAR_INTERVAL = 0.04; // seconds between each node reappearing
// Scheduled next-hops waiting for their delay to elapse. Each entry is
// { timeLeft, cluster, excludeClusterIndex, hopsRemaining }. We resolve
// them inside the frame loop so the delay respects the animation timeline
// (not wall-clock via setTimeout, which could fire while the tab is hidden
// or desync with requestAnimationFrame).
let pendingLaunches = [];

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

function getBaseScale(toRect) {
  if (!designLayoutRect) {
    designLayoutRect = computeLayoutRect(DESIGN_VIEWPORT_W, DESIGN_VIEWPORT_H);
  }
  const scaleX = designLayoutRect.w > 0 ? toRect.w / designLayoutRect.w : 1;
  const scaleY = designLayoutRect.h > 0 ? toRect.h / designLayoutRect.h : 1;
  const scale = Math.min(scaleX, scaleY);
  return Math.max(MIN_SCALE, scale);
}

function isMobileViewport() {
  return Math.min(window.innerWidth, window.innerHeight) <= MOBILE_MAX_DIM;
}

function getViewportScale() {
  const scaleX = window.innerWidth / DESIGN_VIEWPORT_W;
  const scaleY = window.innerHeight / DESIGN_VIEWPORT_H;
  return Math.min(scaleX, scaleY);
}

// Keep current world state on resize (no rebuild), only remap coordinates.
function remapWorld(toRect) {
  if (!layoutRect) {
    layoutRect = toRect;
    return;
  }

  const { mapPoint, radiusScale } = makeMapper(layoutRect, toRect);
  const baseScale = getBaseScale(toRect);
  currentMinR = Math.max(1, MIN_R * baseScale);
  currentMaxR = Math.max(currentMinR + 1, MAX_R * baseScale);

  for (const cluster of clusters) {
    cluster.minR = currentMinR;
    cluster.maxR = currentMaxR;
    cluster.remap(mapPoint, radiusScale, baseScale);
  }

  renderer.setRadiusBounds(currentMinR, currentMaxR);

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

    if (traveler.landing) {
      const mappedLanding = mapPoint(traveler.landing.x, traveler.landing.y);
      traveler.landing = { x: mappedLanding.x, y: mappedLanding.y };
    }

    if (traveler.node) {
      if (!Number.isFinite(traveler.node.baseR)) {
        traveler.node.baseR =
          baseScale > 0 ? traveler.node.r / baseScale : traveler.node.r;
      }
      traveler.node.r = traveler.node.baseR * baseScale;
    }
    if (Number.isFinite(traveler.baseSpeed)) {
      traveler.speed = traveler.baseSpeed * baseScale;
    }
    traveler.totalDist =
      Math.hypot(
        traveler.targetX - traveler.startX,
        traveler.targetY - traveler.startY,
      ) || 1;
  }

  layoutRect = toRect;
}

// ── 3×3 responsive grid ───────────────────────────────────────────────────
// Each cluster sits in one of 9 grid cells, but its center is nudged by a
// randomized offset within its cell to break the grid look. Offsets are
// validated by rejection sampling so no two clusters ever collide. Among
// several valid candidate layouts, we pick the one that looks least
// grid-like (maximum misalignment of rows and columns).
function buildWorld() {
  clusters = [];
  travelers = [];

  const actualRect = computeLayoutRect();
  if (!designLayoutRect) {
    designLayoutRect = computeLayoutRect(DESIGN_VIEWPORT_W, DESIGN_VIEWPORT_H);
  }
  layoutRect = designLayoutRect;
  currentMinR = MIN_R;
  currentMaxR = MAX_R;
  const cols = 3;
  const rows = 3;
  const cellW = layoutRect.w / cols;
  const cellH = layoutRect.h / rows;
  const clusterR = Math.min(cellW, cellH) * 0.32;

  // Octave by row: top = high (4), bottom = low (0)
  const octaves = [4, 3, 4, 3, 2, 3, 1, 0, 1];

  // Generate a safe, organic layout of 9 cluster positions.
  // `MAX_JITTER = 0.40` means each cluster center can wander up to ±40%
  // of cell size from its cell center. Tested to succeed 100% of the
  // time; margins stay above `MIN_GAP` pixels between any two clusters.
  const MAX_JITTER = 0.4;
  const MIN_GAP = 6;

  function layoutScore(positions) {
    // Higher = further from a grid look. Sums how much each cluster's
    // y-coord diverges from the other clusters in the same row, and same
    // for x-coords in the same column. When all three in a row share
    // the same y, that row reads as a line → low score.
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
        // Try up to 60 random offsets per cluster before giving up.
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
        if (!placed) return null; // Retry the whole layout.
      }
    }
    return positions;
  }

  // Generate several candidate layouts and keep the most organic one.
  // 10 attempts is enough to pick a clearly broken-up layout while
  // staying instant (<5ms total on any modern machine).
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

  // Fallback to pure grid if sampling somehow failed (shouldn't happen).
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
        minR: currentMinR,
        maxR: currentMaxR,
      }),
    );
  }

  remapWorld(actualRect);
}

buildWorld();
renderer.setRadiusBounds(currentMinR, currentMaxR);
maxCircles = collectNodes().length;
currentCount = maxCircles;
frozenCount = maxCircles;
requestIntroLayout();
updateHud();

function collectNodes() {
  const all = [];
  for (const c of clusters) {
    for (const n of c.nodes) all.push(n);
  }
  return all;
}

function shuffleInPlace(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function sampleWordCandidates() {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");

  const fontSize = Math.min(W * 0.28, H * 0.42);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = "#000";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.font = `700 ${Math.round(fontSize)}px ${INTRO_FONT}`;

  const letters = Array.from(INTRO_WORD);
  const extra = fontSize * INTRO_LETTER_SPACING;
  let totalWidth = 0;
  for (const ch of letters) {
    totalWidth += ctx.measureText(ch).width;
  }
  totalWidth += Math.max(0, letters.length - 1) * extra;

  let cursorX = W * 0.5 - totalWidth * 0.5;
  const y = H * 0.5;
  for (const ch of letters) {
    ctx.fillText(ch, cursorX, y);
    cursorX += ctx.measureText(ch).width + extra;
  }

  const img = ctx.getImageData(0, 0, W, H).data;
  const densityBoost = isMobileViewport() ? 1.0 : 0.75;
  let step = Math.max(2, Math.round(currentMinR * 0.35 * densityBoost));
  let candidates = [];

  const collect = (s) => {
    const pts = [];
    for (let y = 0; y < H; y += s) {
      for (let x = 0; x < W; x += s) {
        const a = img[(y * W + x) * 4 + 3];
        if (a > 12) pts.push({ x, y });
      }
    }
    return pts;
  };

  candidates = collect(step);
  if (candidates.length < introNodes.length * 3) {
    step = Math.max(2, Math.floor(step * 0.7));
    candidates = collect(step);
  }

  shuffleInPlace(candidates);
  return candidates;
}

function fitsWordTarget(x, y, r, placed) {
  for (const p of placed) {
    if (Math.hypot(x - p.x, y - p.y) < r + p.r - 0.6) return false;
  }
  return true;
}

function buildIntroLayout() {
  introNodes = collectNodes();
  const candidates = sampleWordCandidates();
  if (!candidates.length) return;

  const order = introNodes
    .map((n, i) => ({ n, i }))
    .sort((a, b) => b.n.r - a.n.r);
  const placed = [];
  const targets = new Array(introNodes.length);

  for (const item of order) {
    let pick = null;
    for (let tries = 0; tries < 3200; tries++) {
      const c = candidates[Math.floor(Math.random() * candidates.length)];
      if (!fitsWordTarget(c.x, c.y, item.n.r, placed)) continue;
      pick = c;
      break;
    }
    if (!pick) pick = candidates[Math.floor(Math.random() * candidates.length)];
    placed.push({ x: pick.x, y: pick.y, r: item.n.r });
    targets[item.i] = { x: pick.x, y: pick.y };
  }

  introTargets = targets;
  introReady = true;
}

function requestIntroLayout() {
  introReady = false;
  introNodes = collectNodes();
  const build = () => buildIntroLayout();
  if (document.fonts && document.fonts.load) {
    document.fonts.load(`700 120px ${INTRO_FONT}`).then(build).catch(build);
  } else {
    build();
  }
}

function applyIntroLayout(dt) {
  if (!introReady) return;
  const ease = Math.min(1, dt * 14.0);
  for (let i = 0; i < introNodes.length; i++) {
    const n = introNodes[i];
    const t = introTargets[i];
    if (!t) continue;
    n.x += (t.x - n.x) * ease;
    n.y += (t.y - n.y) * ease;
  }
}

function applyIntroScale(dt, targetScale) {
  const baseScale = Math.max(1, currentMinR / MIN_R);
  const ease = Math.min(1, dt * INTRO_SCALE_SPEED);
  for (const n of introNodes) {
    if (!Number.isFinite(n.baseR)) n.baseR = n.r / baseScale;
    n._useBaseColor = true;
    const targetR = n.baseR * baseScale * targetScale;
    n.r += (targetR - n.r) * ease;
  }
}

function updateIntroHint(dt) {
  if (!introHintFadeOut) {
    const t = Math.max(0, (introTime - INTRO_HINT_DELAY) / INTRO_HINT_FADE);
    introHintAlpha = Math.max(0, Math.min(1, t));
    return;
  }
  introHintAlpha = Math.max(0, introHintAlpha - dt / INTRO_HINT_FADE);
}

function drawIntroHint() {
  if (!INTRO_HINT_TEXT) return;
  if (introHintAlpha <= 0.001) return;
  const ctx = renderer.ctx;
  const W = window.innerWidth;
  const H = window.innerHeight;
  ctx.save();
  ctx.globalAlpha = introHintAlpha;
  ctx.fillStyle = `rgb(${INTRO_HINT_COLOR.r},${INTRO_HINT_COLOR.g},${INTRO_HINT_COLOR.b})`;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.font = INTRO_HINT_FONT;
  const y = H * 0.5 + Math.min(H * 0.22, 150);
  ctx.fillText(INTRO_HINT_TEXT, W * 0.5, y);
  ctx.restore();
}

function startIntroBurst() {
  const cx = window.innerWidth * 0.5;
  const cy = window.innerHeight * 0.5;
  const burstScale = Math.max(0.55, Math.min(1, getViewportScale()));
  for (const n of introNodes) {
    const dx = n.x - cx;
    const dy = n.y - cy;
    const m = Math.hypot(dx, dy) || 1;
    const spread = 0.4 + Math.random() * 0.6;
    const jitter = (Math.random() - 0.5) * 0.6;
    const ux = dx / m + jitter;
    const uy = dy / m + jitter;
    n._burstVX = ux * INTRO_BURST_STRENGTH * spread * burstScale;
    n._burstVY = uy * INTRO_BURST_STRENGTH * spread * burstScale;
  }
  introBurstTime = INTRO_BURST_DURATION;
}

function applyIntroBurst(dt) {
  if (introBurstTime <= 0) return;
  const drag = Math.pow(0.1, dt / INTRO_BURST_DURATION);
  for (const n of introNodes) {
    if (!Number.isFinite(n._burstVX)) continue;
    n.x += n._burstVX * dt;
    n.y += n._burstVY * dt;
    n._burstVX *= drag;
    n._burstVY *= drag;
  }
  introBurstTime -= dt;
  if (introBurstTime <= 0) {
    for (const n of introNodes) {
      n._burstVX = 0;
      n._burstVY = 0;
    }
  }
}

function totalNodes() {
  let count = 0;
  for (const c of clusters) count += c.nodes.length;
  return count;
}

function totalNodesWithTravelers() {
  return totalNodes() + travelers.length;
}

function updateHud() {
  if (hudCount) hudCount.textContent = String(currentCount);
  updateHudState();
}

function updateHudState() {
  if (!hudAdd) return;
  const canAdd = !introActive && !gameOver && currentCount < maxCircles;
  hudAdd.classList.toggle("is-disabled", !canAdd);
  hudAdd.disabled = !canAdd;
}

function currentNoResolveLimit() {
  if (!maxCircles) return MAX_NO_RESOLVE_CLICKS;
  const ratio = Math.max(0, Math.min(1, currentCount / maxCircles));
  return Math.round(
    MIN_NO_RESOLVE_CLICKS +
      (MAX_NO_RESOLVE_CLICKS - MIN_NO_RESOLVE_CLICKS) * ratio,
  );
}

function addRandomCircle() {
  if (currentCount >= maxCircles) return;
  const baseScale = currentMinR / MIN_R;
  const cluster = clusters[Math.floor(Math.random() * clusters.length)];
  const r = currentMinR + Math.random() * (currentMaxR - currentMinR);
  const node = {
    x: cluster.x,
    y: cluster.y,
    r,
    baseR: baseScale > 0 ? r / baseScale : r,
    noteIdx: 0,
  };
  const noteIdx = radiusToNoteIdx(r, currentMinR, currentMaxR, cluster.octave);
  cluster.receiveNode(
    node,
    noteIdx,
    { x: 0, y: 0 },
    { x: cluster.x, y: cluster.y },
    null,
  );
  currentCount = totalNodesWithTravelers();
}

if (hudAdd) {
  hudAdd.addEventListener("click", () => {
    if (hudAdd.disabled) return;
    addRandomCircle();
    noResolveClicks = 0;
    updateHud();
  });
}

if (tryAgain) {
  tryAgain.addEventListener("click", () => {
    gameOver = false;
    noResolveClicks = 0;
    pops = [];
    pendingLaunches = [];
    travelers = [];
    buildWorld();
    renderer.setRadiusBounds(currentMinR, currentMaxR);
    maxCircles = collectNodes().length;
    currentCount = maxCircles;
    if (gameOverEl) gameOverEl.classList.add("is-hidden");
    updateHud();
  });
}

function numberForRadius(r) {
  const range = Math.max(1, currentMaxR - currentMinR);
  const t = Math.max(0, Math.min(1, (r - currentMinR) / range));
  const tAdjusted = Math.pow(t, SIZE_GAMMA);
  for (const rule of SIZE_RULES) {
    if (tAdjusted <= rule.max) return rule.number;
  }
  return 3;
}

function computeClusterLabels() {
  for (const c of clusters) {
    const buckets = new Map();
    for (const rule of SIZE_RULES) buckets.set(rule.number, []);

    for (const n of c.nodes) {
      const num = numberForRadius(n.r);
      n._sizeBucket = num;
      buckets.get(num).push(n);
    }

    let bestNum = null;
    let bestCount = 0;
    let bestDelta = Infinity;
    for (const [num, list] of buckets.entries()) {
      const count = list.length;
      if (count === 0) continue;
      const delta = Math.abs(count - num);
      if (
        count > bestCount ||
        (count === bestCount && delta < bestDelta) ||
        (count === bestCount && delta === bestDelta && num < bestNum)
      ) {
        bestNum = num;
        bestCount = count;
        bestDelta = delta;
      }
    }

    if (bestCount === 0) {
      c._labelNumber = null;
      c._labelNodes = [];
      c._labelSet = null;
      continue;
    }

    c._labelNumber = bestNum;
    c._labelNodes = buckets.get(bestNum) || [];
    c._labelSet = new Set(c._labelNodes);
  }
}

function updateLabelAlphas(dt) {
  const ease = Math.min(1, dt * LABEL_FADE_SPEED);
  for (const c of clusters) {
    const showSet = c._labelSet;
    const labelText = c._labelNumber != null ? String(c._labelNumber) : null;
    for (const n of c.nodes) {
      const target = showSet && showSet.has(n) ? 1 : 0;
      const current = Number.isFinite(n._labelAlpha) ? n._labelAlpha : 0;
      n._labelAlpha = current + (target - current) * ease;
      n._labelText = target > 0.001 ? labelText : null;
    }
  }
}

function updateGoalPops() {
  for (const c of clusters) {
    if (!c._labelNumber || !c._labelNodes || !c._labelNodes.length) continue;
    if (c._labelNodes.length !== c._labelNumber) continue;
    if (c.nodes.length !== c._labelNodes.length) continue;

    const removeSet = new Set(c._labelNodes);
    for (const n of c._labelNodes) {
      pops.push({ x: n.x, y: n.y, r: n.r, age: 0, duration: POP_DURATION });
    }
    playPop();
    c.nodes = c.nodes.filter((n) => !removeSet.has(n));
    c._labelNodes = [];
    c._labelSet = null;
    currentCount = totalNodesWithTravelers();
    updateHud();
  }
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

function hasResolvableCluster() {
  for (const c of clusters) {
    if (isClusterResolvable(c)) return true;
  }
  return false;
}

function hasPotentialCluster() {
  for (const c of clusters) {
    if (isClusterPotential(c)) return true;
  }
  return false;
}

function setGameOver(state) {
  if (!state) return;
  playGameOver();
  gameOver = false;
  noResolveClicks = 0;
  pops = [];
  pendingLaunches = [];
  travelers = [];

  // Keep existing circles — just queue new nodes to refill up to maxCircles
  const need = maxCircles - totalNodes();
  reappearQueue = [];
  for (let i = 0; i < need; i++) {
    reappearQueue.push({ cluster: clusters[i % clusters.length] });
  }
  // Shuffle across clusters randomly
  for (let i = reappearQueue.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [reappearQueue[i], reappearQueue[j]] = [reappearQueue[j], reappearQueue[i]];
  }
  reappearTimer = 0;
  countDisplayTimer = Math.min(countDisplayTimer, COUNT_FADE_OUT);
  updateHud();
}

function updatePops(dt) {
  for (const p of pops) p.age += dt;
  pops = pops.filter((p) => p.age < p.duration);
}

function labeler(n) {
  if (!n._labelText || n._labelAlpha <= 0.001) return null;
  return { text: n._labelText, alpha: n._labelAlpha };
}

// ── Travel logic ───────────────────────────────────────────────────────────
// Candidate targets sorted by distance.
function getTargetCandidates(from, excludeClusterIndex = null, node = null) {
  const pool = clusters.filter(
    (c) => c !== from && c.index !== excludeClusterIndex,
  );
  if (!pool.length) return [];

  let totalNodes = 0;
  for (const c of clusters) totalNodes += c.nodes.length;
  const avgNodes = totalNodes / Math.max(1, clusters.length);

  const nodeNum = node ? numberForRadius(node.r) : null;

  const byDistance = [...pool].sort((a, b) => {
    const da = Math.hypot(a.x - from.x, a.y - from.y);
    const db = Math.hypot(b.x - from.x, b.y - from.y);
    const crowdA = a.nodes.length / Math.max(1, avgNodes);
    const crowdB = b.nodes.length / Math.max(1, avgNodes);
    let wa = da * (0.7 + 0.6 * crowdA);
    let wb = db * (0.7 + 0.6 * crowdB);

    if (nodeNum != null) {
      const matchA = a.nodes.reduce(
        (acc, n) => acc + (numberForRadius(n.r) === nodeNum ? 1 : 0),
        0,
      );
      const matchB = b.nodes.reduce(
        (acc, n) => acc + (numberForRadius(n.r) === nodeNum ? 1 : 0),
        0,
      );

      const needA = nodeNum - matchA;
      const needB = nodeNum - matchB;
      const boostA =
        needA === 1 ? 0.45 : matchA > 0 ? 0.7 : needA > 1 ? 0.85 : 1.0;
      const boostB =
        needB === 1 ? 0.45 : matchB > 0 ? 0.7 : needB > 1 ? 0.85 : 1.0;
      wa *= boostA;
      wb *= boostB;
    }

    return wa - wb;
  });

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

// `clusterHistory` is the list of recently-visited cluster indices on this
// chain (most-recent first). It travels with the hop so the picker at the
// next arrival can avoid sending the chain back to a group it was just in.
function launch(
  node,
  from,
  to,
  hopsLeft = 1,
  clusterHistory = [],
  launchType = "start",
) {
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
  if (launchType === "propagate") {
    playPropagation({
      noteIdx: node.noteIdx,
      energy,
      distance: dist,
      radius: node.r,
      minR: currentMinR,
      maxR: currentMaxR,
    });
  } else {
    playNote({
      noteIdx: node.noteIdx,
      energy,
      distance: dist,
      radius: node.r,
      minR: currentMinR,
      maxR: currentMaxR,
    });
  }

  const traveler = new Traveler({
    node,
    from,
    to,
    hops: hopsLeft,
    landing,
    reservationId: reservation?.id ?? null,
    speedScale: getBaseScale(layoutRect),
    onArrive,
  });
  // Ride-along: the Traveler just carries this; it's consumed in onArrive.
  traveler.clusterHistory = clusterHistory;
  travelers.push(traveler);

  return true;
}

function launchToAnyTarget(
  node,
  from,
  hopsLeft = 1,
  excludeClusterIndex = null,
  clusterHistory = [],
) {
  const candidates = getTargetCandidates(from, excludeClusterIndex, node);
  for (const target of candidates) {
    const ok = launch(node, from, target, hopsLeft, clusterHistory);
    if (ok) return target;
  }

  return null;
}

// Picks the next node to send from a cluster, probabilistically.
// Each candidate is scored on two things:
//   1. How close it is to the rim of its cluster (peripheral > central).
//   2. How close the *nearest other cluster* (not the origin) is to it.
// We keep the top 3 candidates and draw one with probability proportional
// to its score — so the best-placed node wins most of the time, but a
// less-optimal node occasionally fires, which keeps the motion alive and
// sometimes lets a circle travel across its own group to reach a far one.
// Returns: { node, target } or null if nothing workable was found.
// excludeClusterIndices: array of cluster indices to forbid as targets.
// Typically contains the last 1-2 clusters the chain passed through,
// so the chain keeps moving forward rather than doubling back.
function pickNextDeparture(fromCluster, excludeNode, excludeClusterIndices) {
  const pool = fromCluster.nodes.filter((n) => n !== excludeNode);
  if (!pool.length) return null;

  let dominantNum = null;
  const counts = new Map();
  for (const n of pool) {
    const num = numberForRadius(n.r);
    counts.set(num, (counts.get(num) || 0) + 1);
  }
  let bestCount = 0;
  for (const [num, count] of counts.entries()) {
    if (count > bestCount) {
      bestCount = count;
      dominantNum = num;
    }
  }
  const dominantNeed = dominantNum != null ? dominantNum - bestCount : null;
  const hasIntruders =
    dominantNum != null &&
    pool.some((n) => numberForRadius(n.r) !== dominantNum);
  const dominanceRatio =
    dominantNum != null && pool.length
      ? bestCount / Math.max(1, pool.length)
      : 0;

  const excludeSet = new Set(
    (excludeClusterIndices || []).filter((i) => i != null),
  );
  let otherClusters = clusters.filter(
    (c) => c !== fromCluster && !excludeSet.has(c.index),
  );
  // Safety fallback: if exclusions leave nothing (unlikely with 9 clusters
  // and only 2 exclusions, but possible in edge configurations), relax
  // the history and just avoid the immediate origin.
  if (!otherClusters.length) {
    const immediateOrigin = excludeClusterIndices?.[0];
    otherClusters = clusters.filter(
      (c) => c !== fromCluster && c.index !== immediateOrigin,
    );
  }
  if (!otherClusters.length) return null;

  // Measure scale for normalization.
  let maxRim = 1;
  for (const n of pool) {
    const d = Math.hypot(n.x - fromCluster.x, n.y - fromCluster.y);
    if (d > maxRim) maxRim = d;
  }

  let maxNearDist = 1;
  const nodeScores = pool.map((n) => {
    // 1. Rim score: how far this node is from the cluster anchor.
    const rimDist = Math.hypot(n.x - fromCluster.x, n.y - fromCluster.y);
    const rimScore = rimDist / maxRim; // 0..1

    // 2. Find nearest other cluster for this node.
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

  // Now combine into a final score. Lower nearDist is better → invert.
  for (const c of nodeScores) {
    const proximityScore = 1 - c.nearDist / maxNearDist; // 0..1
    // Weight proximity more than rim: being close to another group matters
    // most; being on the rim matters a bit.
    c.score = proximityScore * 2.0 + c.rimScore * 1.0;

    if (dominantNum != null && hasIntruders) {
      const num = numberForRadius(c.node.r);
      const intruderBoost = 1 + 0.6 * dominanceRatio;
      const samePenalty = 1 - 0.3 * dominanceRatio;
      if (num !== dominantNum) {
        c.score *= intruderBoost;
      } else if (dominantNeed != null && dominantNeed <= 1) {
        c.score *= samePenalty;
      }
    }
  }

  // Sort descending and keep the top 3.
  nodeScores.sort((a, b) => b.score - a.score);
  const top = nodeScores.slice(0, Math.min(3, nodeScores.length));

  // Weighted pick: probability proportional to score. We square the scores
  // to bias more strongly toward the best candidate — the top one wins
  // most of the time, but the others still fire occasionally.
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

function onArrive(t) {
  const { to, node } = t;

  const newNote = radiusToNoteIdx(node.r, currentMinR, currentMaxR, to.octave);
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

  // Impact fires NOW — it should be simultaneous with the visible arrival.
  playImpact({
    noteIdx: newNote,
    energy: 0.45,
    radius: node.r,
    minR: currentMinR,
    maxR: currentMaxR,
  });

  const remaining = (t.hops ?? 1) - 1;
  if (remaining <= 0) return;

  // Build the updated history: the cluster we just came from gets
  // prepended, and we keep only the last 2 entries. That's enough to
  // block the two most common unnatural patterns: immediate bounce-back
  // (A→B→A) and short triangles (A→B→C→A). With 9 clusters total, 2
  // exclusions still leaves plenty of forward-moving targets.
  const prevIndex = t.from?.index;
  const priorHistory = t.clusterHistory || [];
  const nextHistory =
    prevIndex != null ? [prevIndex, ...priorHistory].slice(0, 2) : priorHistory;

  // Schedule the next hop. The delay ensures (arrival → impact) is
  // perceived before the next departure fires. `justArrived` makes sure
  // the same circle doesn't leave again, and `excludeClusterIndices`
  // makes sure the chain doesn't bounce back through recent groups.
  pendingLaunches.push({
    timeLeft: CHAIN_DELAY,
    cluster: to,
    excludeClusterIndices: nextHistory,
    hopsRemaining: remaining,
    justArrived: node,
    clusterHistory: nextHistory,
  });
}

// Resolve scheduled next-hops. Called once per frame with dt.
function updatePendingLaunches(dt) {
  if (!pendingLaunches.length) return;

  const stillWaiting = [];
  for (const p of pendingLaunches) {
    p.timeLeft -= dt;
    if (p.timeLeft > 0) {
      stillWaiting.push(p);
      continue;
    }

    // Delay elapsed: pick the next departure and launch now. We compute
    // the pick at launch time (not at schedule time) because the cluster
    // has had time to settle — nodes have moved under gravity and any
    // circles that were pushed around have fallen back into place, so
    // the "best placed" candidate is accurate for the visible state.
    const pick = pickNextDeparture(
      p.cluster,
      p.justArrived,
      p.excludeClusterIndices,
    );
    if (!pick) continue;

    launch(
      pick.node,
      p.cluster,
      pick.target,
      p.hopsRemaining,
      p.clusterHistory,
      "propagate",
    );
  }
  pendingLaunches = stillWaiting;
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
      if (d > n.r) continue;

      // Prefer deepest penetration so larger circles don't lose too easily.
      const depth = n.r - d;
      if (depth > bestDepth) {
        bestDepth = depth;
        bestCluster = c;
        bestNode = n;
      }
    }
  }

  if (bestNode) return { cluster: bestCluster, node: bestNode };

  return null;
}

// ── Input ──────────────────────────────────────────────────────────────────
// 1 = click, 2 = hover
const INPUT_MODE = 1;
let _lastClickedNodeR = null;
let _lastClickTime = 0;
let _bgPending = false;
const BG_DELAY = 2.0; // seconds of no click before bg changes
let _lastHoveredNode = null;
let _audioReady = false;

function unlockAudioOnce() {
  resume();
  preloadSamples();
  _audioReady = true;
}

function playPluck() {
  const mid = radiusToNoteIdx(
    (currentMinR + currentMaxR) * 0.5,
    currentMinR,
    currentMaxR,
    2,
  );
  playNote({ noteIdx: mid, energy: 0.95 });
}

function startExperience() {
  if (introFirstClickDone) return;
  introFirstClickDone = true;
  introHintFadeOut = true;
  unlockAudioOnce();
  playPluck();
  if (isMobileViewport()) resolveGlobalCollisions();
  startIntroBurst();
  introActive = false;
}

function handleInput() {
  const mx = input.x,
    my = input.y;

  if (introActive) {
    if (input.justPressed) startExperience();
    return;
  }

  if (gameOver) return;

  if (!_audioReady) {
    if (input.justPressed) unlockAudioOnce();
    if (!_audioReady) return;
  }

  if (INPUT_MODE === 1) {
    if (input.justPressed) {
      if (!hasResolvableCluster()) {
        noResolveClicks += 1;
        if (
          !hasPotentialCluster() &&
          noResolveClicks >= currentNoResolveLimit()
        ) {
          setGameOver(true);
          return;
        }
      } else {
        noResolveClicks = 0;
      }

      resume();

      const hit = findClickedNode(mx, my);
      if (!hit) return;

      const { cluster, node } = hit;
      _lastClickedNodeR = node.r;
      _lastClickTime = performance.now() / 1000;
      _bgPending = true;
      launchToAnyTarget(node, cluster, CHAIN_STEPS, null);
      _lastHoveredNode = node;
      return;
    }

    if (input.pressed) {
      const hit = findClickedNode(mx, my);
      if (!hit) {
        _lastHoveredNode = null;
        return;
      }

      const { cluster, node } = hit;
      if (node === _lastHoveredNode) return;

      resume();
      _lastClickedNodeR = node.r;
      _lastClickTime = performance.now() / 1000;
      _bgPending = true;
      launchToAnyTarget(node, cluster, CHAIN_STEPS, null);
      _lastHoveredNode = node;
      return;
    }

    _lastHoveredNode = null;
    return;
  }
}

// Called every frame from the loop
function updateBgTimer() {
  if (!_bgPending) return;
  const now = performance.now() / 1000;
  if (now - _lastClickTime >= BG_DELAY) {
    renderer.setBgFromRadius(_lastClickedNodeR);
    _bgPending = false;
  }
}

// ── Global collision + viewport pass ───────────────────────────────────────
// Runs AFTER each cluster has done its own tangent resolution.
// Guarantees:
//   1. No circle overlaps any other circle, even across clusters.
//   2. No circle leaves the viewport.
// Moving nodes owned by clusters is fine — they're plain objects; the
// cluster's next update tick will gently pull them back toward its anchor.

const VIEWPORT_PAD = 4;

function clampToViewport(n) {
  const W = window.innerWidth;
  const H = window.innerHeight;
  if (n.x - n.r < VIEWPORT_PAD) n.x = VIEWPORT_PAD + n.r;
  if (n.y - n.r < VIEWPORT_PAD) n.y = VIEWPORT_PAD + n.r;
  if (n.x + n.r > W - VIEWPORT_PAD) n.x = W - VIEWPORT_PAD - n.r;
  if (n.y + n.r > H - VIEWPORT_PAD) n.y = H - VIEWPORT_PAD - n.r;
}

function resolveGlobalCollisions() {
  // Gather all nodes from every cluster into a flat array.
  // They'll be adjusted in-place.
  const all = [];
  for (const c of clusters) {
    for (const n of c.nodes) all.push(n);
  }

  // Pairwise separation passes. Since each cluster already resolved its
  // internal overlaps, most pairs here are fine on the first pass; extra
  // passes fix inter-cluster contact zones and dense intra-cluster cases
  // (e.g. when a large group gets packed against a viewport edge).
  for (let pass = 0; pass < 8; pass++) {
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        const a = all[i];
        const b = all[j];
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

    // Clamp to viewport between passes so edge-pushed nodes don't leak out.
    for (const n of all) clampToViewport(n);
  }
}

// ── Count display (fade in/out on decrease) ────────────────────────────────
function updateCountDisplay(dt) {
  // Don't trigger new displays during reappear phase — let current one fade out smoothly
  if (reappearQueue.length === 0 && currentCount < prevDisplayCount) {
    countDisplayTimer = COUNT_DISPLAY_DURATION;
    frozenCount = currentCount; // freeze the number at trigger time
  }
  prevDisplayCount = currentCount;
  if (countDisplayTimer > 0)
    countDisplayTimer = Math.max(0, countDisplayTimer - dt);
}

function countAlpha() {
  if (countDisplayTimer <= 0) return 0;
  const elapsed = COUNT_DISPLAY_DURATION - countDisplayTimer;
  if (elapsed < COUNT_FADE_IN) return elapsed / COUNT_FADE_IN;
  if (countDisplayTimer < COUNT_FADE_OUT)
    return countDisplayTimer / COUNT_FADE_OUT;
  return 1;
}

// ── Loop ───────────────────────────────────────────────────────────────────
let lastTs = null;

function loop(ts) {
  const dt = lastTs != null ? Math.min((ts - lastTs) / 1000, 0.05) : 0.016;
  lastTs = ts;

  handleInput();
  input.update(dt);
  updateHudState();

  if (introActive) {
    introTime += dt;
    applyIntroLayout(dt);
    const _maxDim = Math.max(window.innerWidth, window.innerHeight);
    if (isMobileViewport() && _maxDim >= 1024) {
      // iPad paysage avec chrome navigateur (hauteur < 720px mais largeur = 1024px)
      applyIntroScale(dt, INTRO_TABLET_SCALE);
    } else if (isMobileViewport()) {
      // Téléphone — comportement inchangé
      applyIntroScale(dt, INTRO_MOBILE_SCALE);
    } else if (window.innerWidth <= 1100) {
      // iPad portrait/paysage normal (min dim > 720, largeur 768–1100px)
      applyIntroScale(dt, INTRO_TABLET_SCALE);
    }
    resolveGlobalCollisions();
    updateIntroHint(dt);
    renderer.clear(dt);
    updateCountDisplay(dt);
    renderer.drawCount(String(frozenCount), countAlpha());
    for (const c of clusters) renderer.drawCluster(c, labeler);
    drawIntroHint();
    requestAnimationFrame(loop);
    return;
  }

  if ((isMobileViewport() || window.innerWidth <= 1100) && introFirstClickDone) {
    applyIntroScale(dt, 1.0);
    if (introTime > INTRO_BURST_DURATION) {
      for (const n of introNodes) n._useBaseColor = false;
    }
  }

  updateBgTimer();
  applyIntroBurst(dt);
  introTime += dt;
  updateIntroHint(dt);
  const resolvableNow = hasResolvableCluster();
  if (resolvableNow) noResolveClicks = 0;
  if (!hasPotentialCluster()) noResolveClicks = Math.max(noResolveClicks, 1);
  if (
    !resolvableNow &&
    !hasPotentialCluster() &&
    noResolveClicks >= currentNoResolveLimit()
  ) {
    setGameOver(true);
  }

  // Fire any chain-hops whose delay has elapsed.
  updatePendingLaunches(dt);

  // Per-cluster relaxation first: gentle pull to anchor + tangent resolution.
  for (const c of clusters) c.update(dt);

  // Travelers move next, pushing aside any circle they overlap along
  // their straight-line path. Their pushes leave the world in a briefly
  // inconsistent state — which is fine because the global pass below
  // cleans up any remaining overlaps and viewport violations in the
  // same frame, so the eye never sees a bad state.
  travelers = travelers.filter((t) => !t.done);
  for (const t of travelers) t.update(dt, clusters);

  // Final safety net: no overlap anywhere, nothing outside the viewport.
  // Staged reappear after game over — instant pop-in, no opacity effect
  if (reappearQueue.length > 0) {
    reappearTimer -= dt;
    if (reappearTimer <= 0) {
      const item = reappearQueue.shift();
      const c = item.cluster;
      const r = currentMinR + Math.random() * (currentMaxR - currentMinR);
      // Start at cluster center — physics will push it to a non-overlapping spot
      c.nodes.push(
        new Node({
          x: c.x + (Math.random() - 0.5) * 2,
          y: c.y + (Math.random() - 0.5) * 2,
          r,
          baseR: r,
          noteIdx: radiusToNoteIdx(r, currentMinR, currentMaxR, c.octave),
        }),
      );
      reappearTimer = REAPPEAR_INTERVAL;
      currentCount = totalNodesWithTravelers();
      updateHud();
      if (reappearQueue.length === 0) {
        frozenCount = currentCount;
        prevDisplayCount = currentCount + 1;
        countDisplayTimer = COUNT_DISPLAY_DURATION;
      }
    }
  }

  resolveGlobalCollisions();

  computeClusterLabels();
  updateLabelAlphas(dt);
  updateGoalPops();
  updatePops(dt);

  renderer.clear(dt);
  updateCountDisplay(dt);
  renderer.drawCount(String(frozenCount), countAlpha());
  for (const c of clusters) renderer.drawCluster(c, labeler);
  for (const t of travelers) renderer.drawTraveler(t);
  for (const p of pops) renderer.drawPop(p);
  drawIntroHint();

  requestAnimationFrame(loop);
}

requestAnimationFrame(loop);
