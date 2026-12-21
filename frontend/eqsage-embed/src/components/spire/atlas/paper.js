import { assetUrl } from '../../../embed-config.js';

const backgrounds = new Map();

function load(file) {
  const image = new Image();
  image.src = assetUrl(`static/atlas/${file}.webp`);
  return image.decode().then(() => image);
}

// Reuse two local backdrops across the atlas. A rock underlay leaves the
// excavated floor silhouettes visible even in very narrow passages.
export function preparePaper(parchment, stone) {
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
  const tile = Math.floor(stone.width / 2) - 12;
  const w = sheet.width / 2, h = sheet.height / 2;
  for (const x of [-1, 1]) {
    for (const y of [-1, 1]) {
      ctx.setTransform(x, 0, 0, y, w, h);
      ctx.drawImage(stone, 5, 5, tile, tile, 0, 0, w, h);
    }
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = 'rgba(25,21,18,.33)';
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  return sheet;
}

export function loadPaper(dungeon) {
  if (!backgrounds.has(dungeon)) {
    const ready = Promise.all([load('parchment'), dungeon ? load('stone') : null])
      .then(([paper, stone]) => preparePaper(paper, stone))
      .catch(() => {
        backgrounds.delete(dungeon);
        return null;
      });
    backgrounds.set(dungeon, ready);
  }
  return backgrounds.get(dungeon);
}
