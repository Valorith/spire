import { assetUrl } from '../../../embed-config.js';

const backgrounds = new Map();
const resolvedBackgrounds = new Map();

function paperKey(dungeon, ice = false, underwater = false) {
  return dungeon ? (underwater ? 'underwater-dungeon' : ice ? 'ice-dungeon' : 'dungeon') : 'outdoor';
}

export function cachedPaper(dungeon, ice = false, underwater = false) {
  return resolvedBackgrounds.get(paperKey(dungeon, ice, underwater)) ?? null;
}

function load(file) {
  const image = new Image();
  image.src = assetUrl(`static/atlas/${file}.webp`);
  return image.decode().then(() => image);
}

// Build a seamlessly-wrapping tile from the top-left cavern rock quadrant of
// stone.webp using a feathered overlap blend (never mirroring, so large cavern
// backdrops have no Rorschach symmetry seams).
function seamlessRockTile(stone) {
  const side = Math.floor(stone.width / 2);
  const margin = 6;
  const usable = side - 2 * margin;
  const overlap = Math.min(96, Math.floor(usable * 0.16));
  const size = usable - overlap;
  const tmp = document.createElement('canvas');
  tmp.width = size;
  tmp.height = usable;
  const tctx = tmp.getContext('2d');
  tctx.drawImage(stone, margin, margin, size, usable, 0, 0, size, usable);
  for (let x = 0; x < overlap; x++) {
    const t = x / overlap;
    const s = t * t * (3 - 2 * t);
    tctx.globalAlpha = 1 - s;
    tctx.drawImage(stone, margin + size + x, margin, 1, usable, x, 0, 1, usable);
  }
  const tile = document.createElement('canvas');
  tile.width = size;
  tile.height = size;
  const ctx = tile.getContext('2d');
  ctx.drawImage(tmp, 0, 0, size, size, 0, 0, size, size);
  for (let y = 0; y < overlap; y++) {
    const t = y / overlap;
    const s = t * t * (3 - 2 * t);
    ctx.globalAlpha = 1 - s;
    ctx.drawImage(tmp, 0, size + y, size, 1, 0, y, size, 1);
  }
  return tile;
}

// Reuse local backdrops across the atlas. A rock underlay leaves the
// excavated floor silhouettes visible even in very narrow passages.
export function preparePaper(parchment, stone, ice = false, underwater = false) {
  if (!stone) {
    return parchment;
  }
  const sheet = document.createElement('canvas');
  sheet.width = parchment.width;
  sheet.height = parchment.height;
  const ctx = sheet.getContext('2d');
  ctx.drawImage(parchment, 0, 0);
  ctx.globalCompositeOperation = 'source-atop';
  ctx.globalAlpha = 0.96;
  const tile = seamlessRockTile(stone);
  const pattern = ctx.createPattern(tile, 'repeat');
  if (pattern) {
    ctx.fillStyle = pattern;
    ctx.fillRect(0, 0, sheet.width, sheet.height);
  } else {
    ctx.drawImage(tile, 0, 0, sheet.width, sheet.height);
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = underwater ? 'rgba(12,50,66,.56)' : ice ? 'rgba(20,38,52,.46)' : 'rgba(25,21,18,.34)';
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  return sheet;
}

export function loadPaper(dungeon, ice = false, underwater = false) {
  const key = paperKey(dungeon, ice, underwater);
  if (!backgrounds.has(key)) {
    const ready = Promise.all([load('parchment'), dungeon ? load('stone') : null])
      .then(([paper, stone]) => {
        const prepared = preparePaper(paper, stone, ice, underwater);
        if (prepared) {
          resolvedBackgrounds.set(key, prepared);
        }
        return prepared;
      })
      .catch(() => {
        backgrounds.delete(key);
        return null;
      });
    backgrounds.set(key, ready);
  }
  return backgrounds.get(key);
}
