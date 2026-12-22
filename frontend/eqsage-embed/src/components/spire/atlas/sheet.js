import { useEffect, useMemo, useRef, useState } from 'react';
import { loadSurvey } from './survey-source.js';
import { loadBundledTerrain } from './bundled-terrain.js';
import { nearestElevation } from './survey.js';
import { extractSurveyPaths } from './road-field.js';
import { cachedPaper, loadPaper } from './paper.js';
import { mapStyle } from './map-style.js';
import { zoneKey } from './world.js';
import { contains, paperMargin } from './projection.js';

const valid = value => Number.isFinite(value) && Math.abs(value) < 65536;

const parseCoordinate = value => value === null || value === undefined ||
  (typeof value === 'string' && !value.trim()) ? NaN : Number(value);

export function safePoint(zone) {
  const [x, y, z] = [zone.safe_x, zone.safe_y, zone.safe_z].map(parseCoordinate);
  return valid(x) && valid(y) ? { x, y, z: valid(z) ? z : null } : null;
}

function landmarkBounds(points) {
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  // A map without surveyed edges is a coordinate grid, not a claim
  // about the boundary of an unknown zone.
  const gap = points.length < 3 ? 1500 : Math.max(150, Math.max(maxX - minX, maxY - minY) * 0.14);
  return { minX: minX - gap, maxX: maxX + gap, minY: minY - gap, maxY: maxY + gap };
}

async function builtInLabels(zone) {
  const { default: landmarks } = await import('../../../viewer/common/zoneDetails.json');
  const rows = landmarks[zone.short_name.toLowerCase()];
  if (!Array.isArray(rows)) {
    return [];
  }
  return rows.filter(p => valid(p.x) && valid(p.y) && p.description &&
    !/https?:|www\.|^(?:credits?|map by|map:)/i.test(p.description))
    .map(p => ({ x: p.x, y: p.y, z: p.z, name: p.description }));
}

// Some map packs describe another revision of the same zone. A few
// disjoint rooms can just be models outside the terrain, so only suppress
// an overlay when the bulk of it falls outside the entire zone (e.g. old
// Bazaar vs. the redesigned Bazaar). Never use its Z hints for a drop.
function registerSurvey(zone, survey, terrain) {
  if (!terrain || !survey) {
    return survey;
  }
  const { minX, minY, maxX, maxY } = terrain.bounds;
  // The original Arena exits through its long western passage. The newer
  // circular map fits inside most of that box but exits to the south.
  if (zone.short_name?.toLowerCase() === 'arena' && maxX > 1400 &&
    survey.bounds?.maxX < 1200 && survey.bounds.minY < -1050) {
    return null;
  }
  const step = Math.max(1, Math.ceil(survey.lines.length / 512));
  const radius = terrain.elevation && 3 * Math.max((maxX - minX) / terrain.width, (maxY - minY) / terrain.height);
  const votes = new Map();
  let tested = 0, inside = 0;
  for (let i = 0; i < survey.lines.length; i += step) {
    const { x1, y1, z1, x2, y2, z2, layer } = survey.lines[i];
    const x = (x1 + x2) / 2, y = (y1 + y2) / 2;
    tested++;
    if (x < minX || x > maxX || y < minY || y > maxY) {
      continue;
    }
    inside++;
    // Some packs negate Z on line segments as well as X and Y. Require
    // strong evidence from the installed mesh for each layer independently.
    const z = (z1 + z2) / 2;
    if (!Number.isFinite(radius) || Math.abs(z) < 12) {
      continue;
    }
    const tally = votes.get(layer) ?? { samples: 0, normal: 0, reversed: 0 };
    let normal = false, reversed = false;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const height = terrain.elevation(x + dx * radius, y + dy * radius);
        if (!Number.isFinite(height)) {
          continue;
        }
        if (Math.abs(height - z) < 10) {
          normal = true;
        }
        if (Math.abs(height + z) < 10) {
          reversed = true;
        }
      }
    }
    tally.samples++;
    if (normal) {
      tally.normal++;
    }
    if (reversed) {
      tally.reversed++;
    }
    votes.set(layer, tally);
  }
  if (inside < tested * 0.25) {
    return null;
  }
  // A few stray lines can double the map extent. In Crypt of Shade
  // three strokes are more than 1,900 units from the rest of the rooms.
  // Change only the initial frame when almost every sample is on terrain.
  const span = b => Math.max(b.maxX - b.minX, b.maxY - b.minY);
  if (tested >= 100 && inside >= tested * 0.98 && span(survey.bounds) > 2 * span(terrain.bounds)) {
    survey = { ...survey, bounds: terrain.bounds };
  }
  const inverted = new Set();
  for (const [layer, { samples, normal, reversed }] of votes) {
    if (reversed >= 24 && reversed >= 0.35 * samples && reversed > 4 * normal) {
      inverted.add(layer);
    }
  }
  return inverted.size ? { ...survey, inverted } : survey;
}

// Only the XY registration matters to the terrain painter. Use the same
// revision and coverage checks as the final labels and landing hints.
export function registeredPaths(zone, survey, bounds) {
  return extractSurveyPaths(registerSurvey(zone, survey, { bounds }));
}

function surveyBounds(survey, terrain) {
  if (!survey || terrain?.deck) {
    return terrain?.bounds;
  }
  if (!terrain) {
    return survey.bounds;
  }
  const { minX, minY, maxX, maxY } = survey.bounds;
  const b = terrain.bounds;
  // Some ship surveys contain just a railing or a single line on a large
  // water plane. Avoid fitting the whole viewport to a handful of pixels.
  const span = Math.max(maxX - minX, maxY - minY);
  if (span * 10 < Math.max(b.maxX - b.minX, b.maxY - b.minY)) {
    return b;
  }
  return survey.bounds;
}

export function makeSheet(zone, survey, terrain, landmarks, paper = null) {
  const registered = registerSurvey(zone, survey, terrain);
  if (survey && !registered) {
    landmarks = [];
  }
  survey = registered;
  const safe = safePoint(zone);
  const labels = survey?.labels?.length ? survey.labels : landmarks;
  const priority = ({ name }) => /^to\s/i.test(name) ? 0 :
    /\b(?:bank|guild|camp|gate|ruin|inn|tavern|mine|temple|keep|bridge|lift|market|tower|palace|fort|dock|tunnel)s?\b/i.test(name) ? 1 : 2;
  const points = safe ? [...labels, safe] : labels;
  const bounds = surveyBounds(survey, terrain) ?? landmarkBounds(points.length ? points : [{ x: 0, y: 0 }]);
  return { bounds, labels: [...labels].sort((a, b) => priority(a) - priority(b)), survey, terrain, safe, paper, style: mapStyle(zone) };
}

export function dropHeight(sheet, x, y, floor) {
  const z = nearestElevation(sheet.survey, x, y, floor ?? sheet.safe?.z);
  return z ?? floor ?? sheet.terrain?.elevation?.(x, y) ?? sheet.safe?.z ?? null;
}

export function sheetKey(zone) {
  return zone ? JSON.stringify([zoneKey(zone), zone.file_name, zone.map_file_name, zone.castoutdoor]) : '';
}

export function returnPlan({ plan, sheet }, zone, root, position) {
  const next = zoneKey(plan?.zone) === zoneKey(zone) ? { ...plan, zone } : { zone };
  const bounds = sheet?.key === sheetKey(zone) && sheet.root === root ? sheet.data.bounds : null;
  // Returning before the minimap has finished is fine. The zone view
  // still uses the camera point when the file finishes loading.
  // A zone-in can be just past the survey edge (e.g. Loping Plains).
  // Keep it on the paper without widening the area accepted for drops.
  delete next.position;
  if (valid(position?.x) && valid(position?.y) && (!bounds || contains(bounds, position, paperMargin(bounds)))) {
    next.position = position;
    next.view = { x: position.x, y: position.y, zoom: Math.max(1.6, next.view?.zoom ?? 1) };
  }
  return next;
}

// Only the selected zone occupies the cache. The minimap reuses its plan,
// including parsed line work, with no game-file writes or background scans.
// The first 3D visit may itself create the GLB, so retry a miss in the scene.
export function useSheet(atlas, zone, root, scene = false) {
  const key = sheetKey(zone);
  const zoneRef = useRef(zone);
  zoneRef.current = zone;
  const [last, setLast] = useState(null);
  const { dungeon, ice, underwater } = mapStyle(zone);
  const [paper, setPaper] = useState(() => (!key || scene) ? null : cachedPaper(dungeon, ice, underwater));
  useEffect(() => {
    if (!key || scene) {
      setPaper(null);
      return;
    }
    const existing = cachedPaper(dungeon, ice, underwater);
    if (existing) {
      setPaper(existing);
      return;
    }
    setPaper(null);
    let current = true;
    loadPaper(dungeon, ice, underwater).then(image => {
      if (current) {
        setPaper(image);
      }
    });
    return () => {
      current = false;
    };
  }, [key, dungeon, ice, underwater, scene]);
  const matches = entry => entry && entry.key === key && entry.root === root;
  const cached = atlas.current.sheet;
  useEffect(() => {
    if (!key) {
      return;
    }
    const target = zoneRef.current;
    const abort = new AbortController();
    const { signal } = abort;
    const prior = atlas.current.sheet;
    const hit = prior?.key === key && prior.root === root;
    if (!hit) {
      atlas.current.sheet = null;
    }
    const data = hit ? prior.data : null;
    const publish = value => {
      if (signal.aborted) {
        return;
      }
      const entry = { key, root, data: value };
      atlas.current.sheet = entry;
      setLast(entry);
    };
    const finish = () => {
      Object.assign(atlas.current.sheet, { attempted: true, scene, retryAt: performance.now() + 30000 });
    };
    const load = async () => {
      // A failed download or a timed-out decode looks the same as a zone
      // with no map. Allow another attempt on a later visit.
      const best = data?.terrain && (!root || !data.terrain.bundled);
      if (data && (best || ((scene ? prior.scene : prior.attempted) && performance.now() < prior.retryAt))) {
        if (scene) {
          atlas.current.geometry = null;
        }
        return;
      }
      const loaded = atlas.current.geometry;
      const bytes = scene && loaded && sheetKey(loaded.zone) === key && loaded.root === root ? loaded.geometry : null;
      if (scene && bytes) {
        atlas.current.geometry = null;
      }
      // Start survey, local terrain decoding, and the bundled WebP plate in
      // parallel. When a bundled plate is ready first, display it immediately
      // and upgrade in-place once the full-resolution local mesh finishes.
      const pendingSurvey = data?.survey ?? loadSurvey(target, root, signal).catch(() => null);
      const pendingBundled = data?.terrain?.bundled
        ? Promise.resolve(data.terrain)
        : loadBundledTerrain(target, signal).catch(() => null);
      let localDone = false;
      const localRelief = root ? import('./terrain.js').then(async mod => {
        const result = await mod.loadTerrain(target, root, signal, bytes, async bounds => {
          const survey = await pendingSurvey;
          return signal.aborted ? null : registeredPaths(target, survey, bounds);
        });
        if (!result || signal.aborted) {
          return null;
        }
        return { ...result, elevation: (x, y) => mod.terrainElevation(result, x, y) };
      }).catch(() => null).finally(() => {
        localDone = true;
      }) : null;
      // Line work can be slow on a remote client or proxy. Show the plate on
      // its own then, but avoid reframing the map when both arrive together.
      if (!data && !scene) {
        void Promise.all([pendingBundled, new Promise(resolve => setTimeout(resolve, 600))]).then(([plate]) => {
          if (plate && !signal.aborted && !atlas.current.sheet) {
            publish(makeSheet(target, null, plate, []));
          }
        });
      }
      const survey = await pendingSurvey;
      if (signal.aborted) {
        return;
      }
      const labels = data?.labels ?? (survey?.labels?.length ? [] : await builtInLabels(target).catch(() => []));
      if (signal.aborted) {
        return;
      }
      const bundled = await pendingBundled;
      if (signal.aborted) {
        return;
      }
      if (!localRelief) {
        publish(makeSheet(target, survey, bundled, labels));
        finish();
        return;
      }
      let publishedBundled = false;
      if (bundled && !localDone) {
        publish(makeSheet(target, survey, bundled, labels));
        publishedBundled = true;
      }
      const local = await localRelief;
      if (signal.aborted) {
        return;
      }
      if (local || !publishedBundled) {
        publish(makeSheet(target, survey, local ?? bundled, labels));
      }
      finish();
    };
    void load();
    return () => abort.abort();
  }, [atlas, key, root, scene]);
  const data = matches(last) ? last.data : matches(cached) ? cached.data : null;
  // The zone editor can change the safe point without changing the map key.
  // Rebind metadata while keeping the expensive terrain and line work.
  return useMemo(() => {
    if (!data) {
      return null;
    }
    const safe = safePoint(zone);
    const points = safe ? [...data.labels, safe] : data.labels;
    const bounds = data.terrain || data.survey ? data.bounds :
      landmarkBounds(points.length ? points : [{ x: 0, y: 0 }]);
    return { ...data, bounds, safe, paper };
  }, [data, zone, paper]);
}
