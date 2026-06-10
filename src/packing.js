// Circle packing — tangent-first inside a container circle.
// Each circle tries to sit tangent to existing ones.

function dist(ax, ay, bx, by) {
  return Math.sqrt((ax-bx)**2 + (ay-by)**2)
}

function tangentPositions(a, b, r) {
  const D = dist(a.x, a.y, b.x, b.y)
  const ra = a.r + r, rb = b.r + r
  if (D > ra + rb + 0.1 || D < Math.abs(ra - rb) - 0.1 || D < 0.001) return []
  const cosA = (D*D + ra*ra - rb*rb) / (2*D*ra)
  if (cosA < -1 || cosA > 1) return []
  const angle = Math.atan2(b.y - a.y, b.x - a.x)
  const acos  = Math.acos(Math.max(-1, Math.min(1, cosA)))
  return [
    { x: a.x + ra*Math.cos(angle+acos), y: a.y + ra*Math.sin(angle+acos), r },
    { x: a.x + ra*Math.cos(angle-acos), y: a.y + ra*Math.sin(angle-acos), r },
  ]
}

function fits(c, placed, cx, cy, cr) {
  if (dist(c.x, c.y, cx, cy) + c.r > cr + 0.5) return false
  for (const o of placed)
    if (dist(c.x, c.y, o.x, o.y) < c.r + o.r - 0.8) return false
  return true
}

export function packCircles({ cx, cy, cr, count = 14, seed = 0 }) {
  const placed = []

  // Power-law radii: a few large, many small
  const radii = Array.from({ length: count }, (_, i) => {
    const t = i / count
    return Math.max(cr * 0.055, cr * (0.25 * Math.pow(1 - t*0.82, 1.7) + 0.055))
  })
  // Seed shuffle
  for (let i = radii.length - 1; i > 0; i--) {
    const j = Math.abs((i * 1664525 + seed * 22695477) | 0) % (i + 1)
    ;[radii[i], radii[j]] = [radii[j], radii[i]]
  }
  radii.sort((a, b) => b - a)

  for (const r of radii) {
    let best = null, bestTouches = -1

    // Strategy 1: tangent to two existing
    for (let i = 0; i < placed.length; i++)
      for (let j = i+1; j < placed.length; j++)
        for (const c of tangentPositions(placed[i], placed[j], r)) {
          if (!fits(c, placed, cx, cy, cr)) continue
          let t = 0
          for (const o of placed)
            if (Math.abs(dist(c.x,c.y,o.x,o.y) - (c.r+o.r)) < 2) t++
          if (t > bestTouches) { bestTouches = t; best = c }
        }

    // Strategy 2: tangent to one, sweep angles
    if (!best)
      for (const a of placed)
        for (let k = 0; k < 48; k++) {
          const angle = (k/48) * Math.PI * 2
          const c = { x: a.x + Math.cos(angle)*(a.r+r), y: a.y + Math.sin(angle)*(a.r+r), r }
          if (!fits(c, placed, cx, cy, cr)) continue
          let t = 0
          for (const o of placed)
            if (Math.abs(dist(c.x,c.y,o.x,o.y) - (c.r+o.r)) < 2) t++
          if (t > bestTouches) { bestTouches = t; best = c }
        }

    // Strategy 3: random
    if (!best)
      for (let k = 0; k < 600; k++) {
        const a = Math.random() * Math.PI * 2
        const d = Math.sqrt(Math.random()) * (cr - r)
        const c = { x: cx + Math.cos(a)*d, y: cy + Math.sin(a)*d, r }
        if (fits(c, placed, cx, cy, cr)) { best = c; break }
      }

    if (best) placed.push(best)
  }
  return placed
}
