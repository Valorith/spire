// Survey-guided cartographic road extraction for coarse S3D outdoor terrain.
// Classic EQ road quads (e.g. PPATH45, PPATHTOL, CPATH45, SPATH45) are wide
// grass-padded square tiles that produce jagged staircases and oversized
// crossroads blobs when rasterized directly. When a zone's survey supplies
// `path` line work matching those road corridors, extract exact road faces
// (including carving out wide interior grassy medians) and smooth open trails
// into a continuous watercolor road field.

export function extractSurveyPaths(survey) {
  const lines = survey?.lines;
  if (!Array.isArray(lines) || !lines.length) {
    return null;
  }
  const coords = [];
  const indices = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l?.ink !== 'path') {
      continue;
    }
    if (!Number.isFinite(l.x1) || !Number.isFinite(l.y1) || !Number.isFinite(l.x2) || !Number.isFinite(l.y2)) {
      continue;
    }
    coords.push(l.x1, l.y1, l.x2, l.y2);
    indices.push(i);
  }
  if (indices.length < 4) {
    return null;
  }
  return {
    coords : Float32Array.from(coords),
    indices: Uint32Array.from(indices),
  };
}

function rasterPoly(mask, width, height, poly, value) {
  let minY = height, maxY = -1;
  for (let i = 0; i < poly.length; i++) {
    const py = poly[i].y;
    if (py < minY) {
      minY = py;
    }
    if (py > maxY) {
      maxY = py;
    }
  }
  const y0 = Math.max(0, Math.floor(minY));
  const y1 = Math.min(height - 1, Math.ceil(maxY));
  for (let y = y0; y <= y1; y++) {
    const py = y + 0.5;
    const xs = [];
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[j], b = poly[i];
      if ((a.y > py) !== (b.y > py)) {
        xs.push(a.x + (py - a.y) * (b.x - a.x) / (b.y - a.y));
      }
    }
    if (xs.length < 2) {
      continue;
    }
    xs.sort((a, b) => a - b);
    const row = y * width;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const x0 = Math.max(0, Math.ceil(xs[k] - 0.5));
      const x1 = Math.min(width - 1, Math.floor(xs[k + 1] - 0.5));
      for (let x = x0; x <= x1; x++) {
        mask[row + x] = value;
      }
    }
  }
}

function stampCapsule(mask, width, height, ax, ay, bx, by, radius) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const r2 = radius * radius;
  const minX = Math.max(0, Math.floor(Math.min(ax, bx) - radius - 1));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(ax, bx) + radius + 1));
  const minY = Math.max(0, Math.floor(Math.min(ay, by) - radius - 1));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(ay, by) + radius + 1));
  const invLen2 = len2 > 1e-6 ? 1 / len2 : 0;
  for (let y = minY; y <= maxY; y++) {
    const row = y * width;
    const py = y + 0.5;
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5;
      const t = invLen2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) * invLen2)) : 0;
      const ex = px - (ax + t * dx), ey = py - (ay + t * dy);
      const d2 = ex * ex + ey * ey;
      if (d2 < r2) {
        const v = d2 <= (radius - 1) * (radius - 1) ? 1 : Math.max(0, 1 - (Math.sqrt(d2) - (radius - 1)));
        if (v > mask[row + x]) {
          mask[row + x] = v;
        }
      }
    }
  }
}

function roundLoop(poly) {
  const out = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const p0 = poly[(i - 1 + n) % n];
    const p1 = poly[i];
    const p2 = poly[(i + 1) % n];
    const d1 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    const d2 = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    if (d1 > 20 && d2 > 20) {
      const c1 = Math.min(11, d1 * 0.24) / d1;
      const c2 = Math.min(11, d2 * 0.24) / d2;
      out.push({ x: p1.x + (p0.x - p1.x) * c1, y: p1.y + (p0.y - p1.y) * c1 });
      out.push({ x: p1.x + (p2.x - p1.x) * c2, y: p1.y + (p2.y - p1.y) * c2 });
    } else {
      out.push(p1);
    }
  }
  return out;
}

function faceCoverageInGate(poly, gateDist, gateLimit, width, height) {
  let minY = height, maxY = -1;
  for (let i = 0; i < poly.length; i++) {
    const py = poly[i].y;
    if (py < minY) {
      minY = py;
    }
    if (py > maxY) {
      maxY = py;
    }
  }
  const y0 = Math.max(0, Math.floor(minY));
  const y1 = Math.min(height - 1, Math.ceil(maxY));
  const step = Math.max(1, Math.floor((y1 - y0) / 48));
  let total = 0, inside = 0;
  for (let y = y0; y <= y1; y += step) {
    const py = y + 0.5;
    const xs = [];
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[j], b = poly[i];
      if ((a.y > py) !== (b.y > py)) {
        xs.push(a.x + (py - a.y) * (b.x - a.x) / (b.y - a.y));
      }
    }
    if (xs.length < 2) {
      continue;
    }
    xs.sort((a, b) => a - b);
    const row = y * width;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const x0 = Math.max(0, Math.ceil(xs[k] - 0.5));
      const x1 = Math.min(width - 1, Math.floor(xs[k + 1] - 0.5));
      for (let x = x0; x <= x1; x += step) {
        total++;
        if (gateDist[row + x] <= gateLimit) {
          inside++;
        }
      }
    }
  }
  return total ? inside / total : 0;
}

function buildPlanarGraph(segs, mergeTol, capTol) {
  const pts = [];
  const grid = new Map();
  const cellSize = Math.max(2, mergeTol);
  function nodeOf(x, y) {
    const gx = Math.floor(x / cellSize), gy = Math.floor(y / cellSize);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const bucket = grid.get(`${gx + dx}:${gy + dy}`);
        if (!bucket) {
          continue;
        }
        for (let k = 0; k < bucket.length; k++) {
          const id = bucket[k];
          if (Math.hypot(pts[id].x - x, pts[id].y - y) <= mergeTol) {
            return id;
          }
        }
      }
    }
    const id = pts.length;
    pts.push({ x, y, adj: [] });
    const key = `${gx}:${gy}`;
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push(id);
    return id;
  }

  const edgeSet = new Set();
  const edges = [];
  function addEdge(a, b, origIdx = -1) {
    if (a === b) {
      return;
    }
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (edgeSet.has(key)) {
      return;
    }
    edgeSet.add(key);
    const id = edges.length;
    edges.push({ a, b, origIdx });
    pts[a].adj.push({ to: b, id });
    pts[b].adj.push({ to: a, id });
  }

  // Track which original survey indices touch each graph vertex so tiny
  // isolated non-road circles (boulders/tents) are cleanly excluded.
  const nodeOrig = [];
  function recordOrig(node, origIdx) {
    if (origIdx < 0) {
      return;
    }
    while (nodeOrig.length <= node) {
      nodeOrig.push(null);
    }
    if (!nodeOrig[node]) {
      nodeOrig[node] = [];
    }
    nodeOrig[node].push(origIdx);
  }

  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const a = nodeOf(s.x1, s.y1), b = nodeOf(s.x2, s.y2);
    recordOrig(a, s.origIdx);
    if (b !== a) {
      recordOrig(b, s.origIdx);
      addEdge(a, b, s.origIdx);
    }
  }

  // Cap pairs of degree-1 open endpoints within road width (e.g. zone border
  // or bridge approaches where double-lined roads stop without a closing bar).
  const openEnds = [];
  for (let i = 0; i < pts.length; i++) {
    if (pts[i].adj.length === 1) {
      openEnds.push(i);
    }
  }
  const capped = new Set();
  for (let i = 0; i < openEnds.length; i++) {
    const a = openEnds[i];
    if (capped.has(a)) {
      continue;
    }
    let best = -1, bestD = capTol;
    for (let j = i + 1; j < openEnds.length; j++) {
      const b = openEnds[j];
      if (capped.has(b) || pts[a].adj.some(e => e.to === b)) {
        continue;
      }
      const d = Math.hypot(pts[a].x - pts[b].x, pts[a].y - pts[b].y);
      if (d < bestD) {
        bestD = d;
        best = b;
      }
    }
    if (best >= 0) {
      addEdge(a, best);
      capped.add(a);
      capped.add(best);
    }
  }

  // Remove tiny isolated connected components (e.g. small brown landmark rings
  // or stray tent outlines) so they never paint as beige dots on the meadow.
  const minCompLen = Math.max(28, capTol * 1.4);
  const visited = new Uint8Array(pts.length);
  const deadEdge = new Uint8Array(edges.length);
  const keptOrig = new Set();
  for (let i = 0; i < pts.length; i++) {
    if (visited[i] || !pts[i].adj.length) {
      continue;
    }
    const compNodes = [i];
    const compEdges = new Set();
    visited[i] = 1;
    for (let k = 0; k < compNodes.length; k++) {
      const u = compNodes[k];
      for (let j = 0; j < pts[u].adj.length; j++) {
        const e = pts[u].adj[j];
        compEdges.add(e.id);
        if (!visited[e.to]) {
          visited[e.to] = 1;
          compNodes.push(e.to);
        }
      }
    }
    let totalLen = 0;
    for (const eid of compEdges) {
      const { a, b } = edges[eid];
      totalLen += Math.hypot(pts[b].x - pts[a].x, pts[b].y - pts[a].y);
    }
    if (totalLen < minCompLen) {
      for (const eid of compEdges) {
        deadEdge[eid] = 1;
      }
    } else {
      for (let k = 0; k < compNodes.length; k++) {
        const list = nodeOrig[compNodes[k]];
        if (list) {
          for (let m = 0; m < list.length; m++) {
            keptOrig.add(list[m]);
          }
        }
      }
    }
  }

  // Iteratively peel remaining degree-1 open trails.
  const deg = pts.map(p => p.adj.reduce((acc, e) => acc + (deadEdge[e.id] ? 0 : 1), 0));
  const openSegs = [];
  const q = [];
  for (let i = 0; i < deg.length; i++) {
    if (deg[i] === 1) {
      q.push(i);
    }
  }
  while (q.length) {
    const u = q.pop();
    for (let k = 0; k < pts[u].adj.length; k++) {
      const e = pts[u].adj[k];
      if (deadEdge[e.id]) {
        continue;
      }
      deadEdge[e.id] = 1;
      openSegs.push([pts[u], pts[e.to]]);
      deg[u]--;
      deg[e.to]--;
      if (deg[e.to] === 1) {
        q.push(e.to);
      }
    }
  }

  return { pts, edges, deadEdge, openSegs, keptOrig };
}

function extractBoundedFaces(pts, edges, deadEdge) {
  const outHalf = pts.map(() => []);
  const halfEdges = [];
  for (let id = 0; id < edges.length; id++) {
    if (deadEdge[id]) {
      continue;
    }
    const { a, b } = edges[id];
    const h0 = halfEdges.length;
    halfEdges.push({
      from : a,
      to   : b,
      edge : id,
      twin : h0 + 1,
      angle: Math.atan2(pts[b].y - pts[a].y, pts[b].x - pts[a].x),
      used : false,
    });
    halfEdges.push({
      from : b,
      to   : a,
      edge : id,
      twin : h0,
      angle: Math.atan2(pts[a].y - pts[b].y, pts[a].x - pts[b].x),
      used : false,
    });
    outHalf[a].push(h0);
    outHalf[b].push(h0 + 1);
  }
  if (!halfEdges.length) {
    return [];
  }
  for (let i = 0; i < outHalf.length; i++) {
    outHalf[i].sort((a, b) => halfEdges[a].angle - halfEdges[b].angle);
  }
  const nextOf = new Int32Array(halfEdges.length);
  for (let h = 0; h < halfEdges.length; h++) {
    const twin = halfEdges[h].twin;
    const list = outHalf[halfEdges[h].to];
    const idx = list.indexOf(twin);
    nextOf[h] = list[(idx - 1 + list.length) % list.length];
  }

  const rawFaces = [];
  for (let h = 0; h < halfEdges.length; h++) {
    if (halfEdges[h].used) {
      continue;
    }
    const poly = [];
    const faceEdges = [];
    let cur = h, steps = 0;
    while (!halfEdges[cur].used && steps < 4096) {
      halfEdges[cur].used = true;
      poly.push(pts[halfEdges[cur].from]);
      faceEdges.push(halfEdges[cur].edge);
      cur = nextOf[cur];
      steps++;
    }
    if (cur === h && poly.length >= 3) {
      let area2 = 0, perim = 0;
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i], r = poly[(i + 1) % poly.length];
        area2 += p.x * r.y - r.x * p.y;
        perim += Math.hypot(r.x - p.x, r.y - p.y);
      }
      rawFaces.push({ poly, faceEdges, area: area2 / 2, perim });
    }
  }
  if (!rawFaces.length) {
    return [];
  }
  // In each connected component the outer unbounded face has negative signed
  // area (CCW in Y-down screen coordinates) and bounded interior faces have
  // positive signed area. Verify against the largest face.
  let maxAbs = rawFaces[0];
  for (let i = 1; i < rawFaces.length; i++) {
    if (Math.abs(rawFaces[i].area) > Math.abs(maxAbs.area)) {
      maxAbs = rawFaces[i];
    }
  }
  const outerSign = Math.sign(maxAbs.area);
  return rawFaces.filter(f => Math.sign(f.area) !== outerSign && Math.abs(f.area) >= 12);
}

// Smooth chained open trail polylines so jagged step-by-step recordings flow naturally.
function smoothOpenChains(openSegs) {
  if (!openSegs.length) {
    return [];
  }
  const ptMap = new Map();
  const nodes = [];
  const keyOf = p => `${Math.round(p.x * 2)}:${Math.round(p.y * 2)}`;
  const idOf = p => {
    const k = keyOf(p);
    let id = ptMap.get(k);
    if (id === undefined) {
      id = nodes.length;
      nodes.push({ x: p.x, y: p.y, adj: [] });
      ptMap.set(k, id);
    }
    return id;
  };
  const segs = [];
  for (let i = 0; i < openSegs.length; i++) {
    const a = idOf(openSegs[i][0]), b = idOf(openSegs[i][1]);
    if (a === b) {
      continue;
    }
    const id = segs.length;
    segs.push({ a, b, used: false });
    nodes[a].adj.push({ to: b, id });
    nodes[b].adj.push({ to: a, id });
  }

  const chains = [];
  const trace = start => {
    for (let k = 0; k < nodes[start].adj.length; k++) {
      const first = nodes[start].adj[k];
      if (segs[first.id].used) {
        continue;
      }
      const chain = [nodes[start]];
      let cur = start, edge = first;
      while (edge) {
        segs[edge.id].used = true;
        cur = edge.to;
        chain.push(nodes[cur]);
        if (nodes[cur].adj.length !== 2) {
          break;
        }
        edge = nodes[cur].adj.find(e => !segs[e.id].used) || null;
      }
      chains.push(chain);
    }
  };
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].adj.length !== 2) {
      trace(i);
    }
  }
  for (let i = 0; i < nodes.length; i++) {
    trace(i);
  }

  // Apply gentle Laplacian smoothing to interior vertices (keeps endpoints/junctions pinned).
  return chains.map(chain => {
    if (chain.length < 3) {
      return chain;
    }
    let pts = chain.map(p => ({ x: p.x, y: p.y }));
    for (let pass = 0; pass < 3; pass++) {
      const next = pts.map(p => ({ x: p.x, y: p.y }));
      for (let i = 1; i < pts.length - 1; i++) {
        next[i].x = pts[i].x * 0.5 + (pts[i - 1].x + pts[i + 1].x) * 0.25;
        next[i].y = pts[i].y * 0.5 + (pts[i - 1].y + pts[i + 1].y) * 0.25;
      }
      pts = next;
    }
    return pts;
  });
}

// Build a smooth survey-guided road field when an outdoor zone has coarse S3D
// road quads (roadHalf >= 5) and well-aligned survey `path` line work.
// Returns null if survey paths do not cleanly cover the zone's roads, letting
// the caller fall back seamlessly to pure terrain-based road rendering.
export function buildSurveyRoadField({
  surveyPaths, bounds, width, height, elevations, inks, roadInk, roadHalf,
  chamferDistance, boxBlurPass,
}) {
  if (!surveyPaths?.coords?.length || !surveyPaths?.indices?.length || roadHalf < 5) {
    return null;
  }
  const n = width * height;
  const tw = bounds.maxX - bounds.minX, th = bounds.maxY - bounds.minY;
  if (!(tw > 0) || !(th > 0)) {
    return null;
  }
  const sx = width / tw, sy = height / th;
  const gatePx = Math.max(22, Math.round(roadHalf * 2.4));
  const gateTenth = gatePx * 10;
  const gateDist = chamferDistance(
    width, height, gateTenth + 20,
    i => elevations[i] !== -Infinity && inks[i] === roadInk,
  );

  const sampleGate = (px, py) => {
    const x = Math.max(0, Math.min(width - 1, Math.round(px)));
    const y = Math.max(0, Math.min(height - 1, Math.round(py)));
    return gateDist[y * width + x];
  };

  // Filter survey path segments to only those aligned with the terrain's ROAD
  // corridor (excludes mountain contour lines, dunes, and off-road trails).
  // Keep densely recorded micro-segments so buildPlanarGraph coalesces them
  // seamlessly without creating gaps along tightly sampled curves.
  const { coords, indices } = surveyPaths;
  const segs = [];
  for (let i = 0; i < indices.length; i++) {
    const o = i * 4;
    const x1 = (bounds.maxX - coords[o]) * sx;
    const y1 = (bounds.maxY - coords[o + 1]) * sy;
    const x2 = (bounds.maxX - coords[o + 2]) * sx;
    const y2 = (bounds.maxY - coords[o + 3]) * sy;
    if (x1 === x2 && y1 === y2) {
      continue;
    }
    const mx = (x1 + x2) * 0.5, my = (y1 + y2) * 0.5;
    if (sampleGate(mx, my) <= gateTenth &&
      (sampleGate(x1, y1) <= gateTenth || sampleGate(x2, y2) <= gateTenth)) {
      segs.push({ x1, y1, x2, y2, origIdx: indices[i] });
    }
  }
  if (segs.length < 6) {
    return null;
  }

  // Extract planar road faces + open trails.
  const mergeTol = 2.6;
  const capTol = Math.min(24, Math.max(14, roadHalf * 1.45));
  const { pts, edges, deadEdge, openSegs, keptOrig } = buildPlanarGraph(segs, mergeTol, capTol);
  const boundedFaces = extractBoundedFaces(pts, edges, deadEdge);

  const maxCorridorWidth = Math.max(22, roadHalf * 1.65);
  // Check whether a wider bounded face contains smaller bounded faces (holes)
  // so a road loop enclosing a grassy median is judged by its net road area.
  const pointInPoly = (px, py, poly) => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[j], b = poly[i];
      if ((a.y > py) !== (b.y > py) && px < a.x + (py - a.y) * (b.x - a.x) / (b.y - a.y)) {
        inside = !inside;
      }
    }
    return inside;
  };
  const faceMeta = boundedFaces.map(f => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let k = 0; k < f.poly.length; k++) {
      const { x, y } = f.poly[k];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    // Sample a point strictly inside face f rather than a boundary vertex
    // (which can be shared with an adjacent exterior face).
    const sign = f.area >= 0 ? 1 : -1;
    let probe = f.poly[0];
    for (let k = 0; k < f.poly.length; k++) {
      const a = f.poly[k];
      const b = f.poly[(k + 1) % f.poly.length];
      const dx = b.x - a.x, dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len < 1e-4) continue;
      const nx = -dy / len * sign;
      const ny = dx / len * sign;
      const mx = (a.x + b.x) * 0.5 + nx * Math.min(0.25, len * 0.1);
      const my = (a.y + b.y) * 0.5 + ny * Math.min(0.25, len * 0.1);
      if (pointInPoly(mx, my, f.poly)) {
        probe = { x: mx, y: my };
        break;
      }
    }
    return { absArea: Math.abs(f.area), minX, maxX, minY, maxY, probe };
  });
  const roadFaces = [];
  const islandHoles = [];
  const filledEdge = new Uint8Array(edges.length);
  for (let i = 0; i < boundedFaces.length; i++) {
    const f = boundedFaces[i];
    const fi = faceMeta[i];
    let netArea = fi.absArea;
    let netPerim = f.perim;
    for (let j = 0; j < boundedFaces.length; j++) {
      if (i === j) continue;
      const fj = faceMeta[j];
      if (fj.absArea >= fi.absArea ||
          fj.minX < fi.minX - 1e-4 || fj.maxX > fi.maxX + 1e-4 ||
          fj.minY < fi.minY - 1e-4 || fj.maxY > fi.maxY + 1e-4) {
        continue;
      }
      if (pointInPoly(fj.probe.x, fj.probe.y, f.poly)) {
        netArea -= fj.absArea;
        netPerim += boundedFaces[j].perim;
      }
    }
    const avgWidth = 2 * Math.max(0, netArea) / Math.max(1, netPerim);
    if (avgWidth <= maxCorridorWidth) {
      if (faceCoverageInGate(f.poly, gateDist, gateTenth, width, height) >= 0.65) {
        roadFaces.push(roundLoop(f.poly));
        // Only mark edges as already having full road width if the face is wide
        // enough to read clearly; hairline slivers (e.g. Steamfont's 2.6px
        // parallel pairs) also get stamped as graceful trails below.
        if (avgWidth >= 5.5) {
          for (let k = 0; k < f.faceEdges.length; k++) {
            filledEdge[f.faceEdges[k]] = 1;
          }
        }
      }
    } else if (Math.abs(f.area) >= 1200) {
      islandHoles.push(roundLoop(f.poly));
      for (let k = 0; k < f.faceEdges.length; k++) {
        filledEdge[f.faceEdges[k]] = 1;
      }
    }
  }

  const mask = new Float32Array(n);
  // 1) Fill closed double-lined road corridors, then carve out wide grassy medians.
  for (let i = 0; i < roadFaces.length; i++) {
    rasterPoly(mask, width, height, roadFaces[i], 1);
  }
  for (let i = 0; i < islandHoles.length; i++) {
    rasterPoly(mask, width, height, islandHoles[i], 0);
  }

  // 2) Stamp smoothed single-line trails, unclosed road edges, and hairline
  // 2-core slivers (e.g. Steamfont) with a graceful cartographic ribbon.
  const ribbonSegs = [...openSegs];
  for (let id = 0; id < edges.length; id++) {
    if (!deadEdge[id] && !filledEdge[id]) {
      ribbonSegs.push([pts[edges[id].a], pts[edges[id].b]]);
    }
  }
  const trailHalf = Math.max(3.4, Math.min(5.0, roadHalf * 0.36));
  const chains = smoothOpenChains(ribbonSegs);
  for (let i = 0; i < chains.length; i++) {
    const ch = chains[i];
    for (let j = 0; j + 1 < ch.length; j++) {
      stampCapsule(mask, width, height, ch[j].x, ch[j].y, ch[j + 1].x, ch[j + 1].y, trailHalf);
    }
  }

  // Verify coverage: require the painted survey roads to cover at least 55% of
  // the terrain's ROAD pixels so incomplete surveys never lose real roads.
  const coverTenth = Math.max(24, Math.round(roadHalf * 2.8)) * 10;
  const coverDist = chamferDistance(width, height, coverTenth + 20, i => mask[i] >= 0.5);
  let roadTotal = 0, roadCovered = 0;
  for (let i = 0; i < n; i++) {
    if (elevations[i] !== -Infinity && inks[i] === roadInk) {
      roadTotal++;
      if (coverDist[i] <= coverTenth) {
        roadCovered++;
      }
    }
  }
  if (!roadTotal || roadCovered / roadTotal < 0.55) {
    return null;
  }

  // Gently widen by ~1px so ~8-10px roads read with crisp presence at 1x full view.
  const widened = new Float32Array(n);
  for (let y = 1; y < height - 1; y++) {
    const r = y * width;
    for (let x = 1; x < width - 1; x++) {
      const i = r + x;
      let m = mask[i];
      if (m < 1) {
        m = Math.max(m, mask[i - 1], mask[i + 1], mask[i - width], mask[i + width]) * 0.85;
      }
      widened[i] = m;
    }
  }

  const tmp = new Float32Array(n);
  const smooth = new Float32Array(n);
  const roadField = new Float32Array(n);
  boxBlurPass(widened, smooth, tmp, width, height, 2);
  boxBlurPass(smooth, roadField, tmp, width, height, 2);

  const vergeField = new Float32Array(n);
  boxBlurPass(roadField, vergeField, tmp, width, height, 5);

  return {
    roadField,
    vergeField,
    paintedPaths: Uint32Array.from(keptOrig),
  };
}
