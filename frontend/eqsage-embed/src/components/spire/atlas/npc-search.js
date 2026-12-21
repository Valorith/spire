import { npcName } from './npc-markers.js';

const fold = text => text.toLowerCase().replace(/['’`]/g, '');

export function filterNpcs(npcs, query) {
  const text = String(query ?? '').trim();
  if (!text) return npcs;
  // Bound the work per dot even if a large block of text is pasted.
  if (text.length > 256) return [];

  const search = text.replace(/^#+/, '').trim();
  if (/^\d+$/.test(search)) {
    const id = Number(search);
    return npcs.filter(n => n.id === id || n.npc === id);
  }

  const terms = fold(search).match(/[^\s_-]+/g);
  if (!terms) return [];
  // Only the wire name preserves the spawn suffix in a pasted EQ name.
  const withDigits = /\d/.test(search);
  return npcs.filter(n => {
    const source = withDigits && n.name.trim() ? n.name : npcName(n);
    const name = fold(source).replace(/-/g, '');
    return terms.every(term => name.includes(term));
  });
}
