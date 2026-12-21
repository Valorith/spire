// Pixel anchors on the original Norrath plate. These are navigation aids,
// never a conversion between unrelated zone coordinate systems. Place
// versions of a zone at the same pin. Uncharted realms stay in the index.
export const plate = { width: 1586, height: 992 };

// Leave the large-scale city buttons clear of the continent titles.
export const regions = [
  { name: 'Antonica', x: 627, y: 377, zoom: 2.05 },
  { name: 'Odus', x: 135, y: 338, zoom: 4.2 },
  { name: 'Faydwer', x: 1323, y: 230, zoom: 2.7 },
  { name: 'Kunark', x: 1190, y: 694, zoom: 2.25 },
  { name: 'Velious', x: 460, y: 775, zoom: 2.45 },
];

// Within a zoom tier, order determines which labels survive collisions.
// The first tier also supplies the large-scale cities. Shared entrances
// and later versions of a city remain individually selectable in search.
const cities = [
  ['qeynos', 302, 414, 'Qeynos'], ['freportw', 971, 339, 'Freeport'],
  ['gfaydark', 1375, 100, 'Greater Faydark'], ['halas', 544, 151],
  ['erudnext', 176, 406, 'Erudin'], ['cabwest', 1292, 760, 'Cabilis'],
  ['thurgadina', 511, 843, 'Thurgadin'], ['rivervale', 712, 299],
  ['neriaka', 924, 239, 'Neriak'], ['akanon', 1461, 168],
  ['kaladima', 1179, 237, 'Kaladim'], ['felwithea', 1435, 303, 'Felwithe'],
  ['grobb', 707, 552], ['oggok', 527, 448], ['paineel', 118, 440],
  ['firiona', 1133, 880, 'Firiona Vie'], ['kael', 631, 868, 'Kael Drakkel'],
  ['skyshrine', 325, 814],
];
const landmarks = [
  ['qeytoqrg', 383, 335, 'Qeynos Hills'], ['blackburrow', 422, 281],
  ['everfrost', 550, 94], ['qey2hh1', 461, 355, 'West Karana'],
  ['northkarana', 577, 307, 'North Karana'], ['eastkarana', 657, 327, 'East Karana'],
  ['southkarana', 576, 385, 'South Karana'], ['highpass', 717, 336],
  ['kithicor', 775, 351], ['ecommons', 888, 346, 'East Commonlands'],
  ['lavastorm', 905, 158], ['nektulos', 887, 279], ['misty', 674, 262],
  ['nro', 948, 410, 'North Ro'], ['oasis', 853, 432, 'Oasis of Marr'],
  ['sro', 885, 476, 'South Ro'], ['innothule', 776, 545],
  ['feerrott', 601, 497], ['rathemtn', 499, 512], ['lakerathe', 443, 463],
  ['guktop', 814, 575, 'Upper Guk'], ['cazicthule', 635, 551],
  ['tox', 105, 391, 'Toxxulia Forest'], ['stonebrunt', 131, 345],
  ['erudsxing', 219, 500], ['oot', 1089, 426], ['crushbone', 1308, 136],
  ['butcher', 1176, 294], ['lfaydark', 1363, 290], ['steamfont', 1479, 222],
  ['cauldron', 1284, 335], ['mistmoore', 1369, 365],
  ['overthere', 1021, 568], ['warslikswood', 1123, 602],
  ['skyfire', 976, 665], ['burningwood', 1062, 679], ['frontiermtns', 1175, 602],
  ['fieldofbone', 1341, 586], ['emeraldjungle', 1389, 698],
  ['lakeofillomen', 1165, 696], ['dreadlands', 1031, 772],
  ['swampofnohope', 1303, 833], ['trakanon', 1445, 777], ['timorous', 1114, 483],
  ['iceclad', 685, 813], ['eastwastes', 593, 811], ['greatdivide', 450, 798],
  ['wakening', 393, 864], ['cobaltscar', 311, 863], ['westwastes', 247, 770],
  ['templeveeshan', 324, 722], ['velketor', 461, 747],
];
const dungeons = [
  ['qeynos2', 325, 385, 'North Qeynos'], ['qcat', 336, 431], ['qrg', 332, 287],
  ['jaggedpine', 284, 227], ['nedaria', 227, 206], ['permafrost', 474, 79],
  ['paw', 541, 417], ['arena', 446, 499], ['beholder', 606, 235],
  ['runnyeye', 655, 221], ['highkeep', 734, 317], ['commons', 832, 349],
  ['befallen', 844, 381], ['freporte', 1011, 363, 'East Freeport'],
  ['freportn', 977, 311, 'North Freeport'], ['najena', 941, 181],
  ['neriakb', 962, 225], ['neriakc', 972, 190], ['soltemple', 846, 188],
  ['soldunga', 849, 133], ['soldungb', 882, 106], ['soldungc', 909, 82],
  ['gukbottom', 774, 606, 'Lower Guk'], ['warrens', 80, 428], ['hole', 144, 451],
  ['erudnint', 149, 371], ['kerraridge', 55, 416],
  ['felwitheb', 1476, 320, 'South Felwithe'], ['kaladimb', 1200, 202, 'North Kaladim'],
  ['kedge', 1292, 389], ['unrest', 1258, 373],
  ['kurn', 1382, 561], ['cabeast', 1340, 745, 'East Cabilis'],
  ['veeshan', 957, 602], ['chardok', 1026, 628], ['chardokb', 995, 621],
  ['droga', 1211, 558], ['nurga', 1203, 647], ['kaesora', 1365, 641],
  ['charasis', 1080, 563], ['dalnir', 1149, 557], ['citymist', 1442, 668],
  ['sebilis', 1450, 820], ['karnor', 1100, 761], ['veksar', 1121, 716],
  ['frozenshadow', 708, 787], ['thurgadinb', 536, 835, 'Icewell Keep'],
  ['crystal', 568, 774], ['sleeper', 630, 786], ['growthplane', 390, 905],
  ['necropolis', 223, 811], ['sirens', 260, 856], ['mischiefplane', 327, 682],
  ['crescent', 525, 309], ['moors', 500, 268], ['steppes', 532, 222],
  ['mesa', 448, 234], ['direwind', 629, 166], ['icefall', 631, 102],
  ['ashengate', 683, 152], ['valdeholm', 636, 59], ['frostcrypt', 576, 38],
  ['stonehive', 559, 270], ['roost', 461, 197], ['sunderock', 670, 203],
  ['vergalid', 697, 189], ['gunthak', 426, 598], ['dulak', 477, 556],
  ['nadox', 399, 551], ['torgiran', 362, 528], ['hatesfury', 490, 625],
  ['dragonscale', 1502, 147], ['lopingplains', 1485, 101],
  ['bloodmoon', 1440, 108], ['hillsofshade', 1492, 282], ['mansion', 1429, 356],
];
const replacements = {
  freportw : 'freeportwest', freporte : 'freeporteast', steamfont: 'steamfontmts',
  ecommons : 'commonlands', highpass : 'highpasshold', highkeep : 'highpasskeep',
  nro      : 'northro', sro      : 'southro', kithicor : 'kithforest', misty    : 'mistythicket',
  tox      : 'toxxulia', befallen : 'befallenb', innothule: 'innothuleb', oot      : 'oceanoftears',
};

export const zoneKey = z => z ? `${z.short_name.toLowerCase()}:${Number(z.version || 0)}` : '';
export const zoneName = z => (z.long_name || z.short_name) + (Number(z.version) > 0 ? ` [v${z.version}]` : '');
export const zoneId = z => `${Number(z.zoneidnumber)}:${Number(z.version || 0)}`;

const placeName = name => String(name ?? '').toLowerCase().replace(/^the\s+/, '').replace(/[^a-z0-9]/g, '');

// A map note is only a navigation link when its destination resolves to
// exactly one entry in this server's catalog. No guessed versions or URLs.
export function zoneExits(labels, catalog, current) {
  const places = new Map();
  for (const zone of catalog) {
    if (Number(zone.version)) {
      continue;
    }
    for (const key of [placeName(zone.short_name), placeName(zone.long_name)]) {
      if (!key) {
        continue;
      }
      if (places.has(key) && places.get(key) !== zone) {
        places.set(key, null);
      } else {
        places.set(key, zone);
      }
    }
  }
  const links = new Map();
  for (const label of labels) {
    if (!/^to\s+/i.test(label.name) || label.name.length > 72) {
      continue;
    }
    const key = placeName(label.name.replace(/^to\s+/i, '').replace(/\s*\([^)]*\)\s*$/, ''));
    const zone = places.get(key);
    if (zone && zoneKey(zone) !== zoneKey(current)) {
      links.set(label, zone);
    }
    if (links.size >= 128) {
      break;
    }
  }
  return links;
}

export function worldPins(catalog, active = [], filter = []) {
  const zones = new Map();
  const live = new Map(active.map(entry => [zoneId(entry.zone), entry]));
  for (const zone of catalog) {
    if (filter.length && !filter.includes(Number(zone.expansion))) {
      continue;
    }
    const name = zone.short_name.toLowerCase();
    if (!zones.has(name)) {
      zones.set(name, []);
    }
    zones.get(name).push(zone);
  }
  const result = [];
  let majorCities = 0;
  for (const [tier, list] of [cities, landmarks, dungeons].entries()) {
    for (const [key, x, y, title] of list) {
      const variants = [...(zones.get(key) ?? []), ...(zones.get(replacements[key]) ?? [])];
      if (!variants.length) {
        continue;
      }
      const major = tier === 0 && majorCities++ < 8;
      // Prefer inhabited versions and keep each exact zone ID. If there
      // are several they share an anchor and receive separate hit targets.
      const occupied = variants.filter(z => live.has(zoneId(z)));
      const visible = occupied.length ? occupied : [variants.find(z => !Number(z.version)) ?? variants[0]];
      visible.forEach((zone, i) => result.push({
        x, y, zone, tier, major, live  : live.get(zoneId(zone)), offset: i - (visible.length - 1) / 2,
        title : title && !Number(zone.version) ? title : zoneName(zone).replace(/^The /i, ''),
      }));
    }
  }
  return result.sort((a, b) => Number(!!b.live) - Number(!!a.live));
}

export function activeZones(catalog, counts) {
  const zones = new Map(catalog.map(z => [zoneId(z), z]));
  const active = new Map();
  for (const row of counts) {
    const key = `${row.zone}:${row.version}`;
    const zone = zones.get(key);
    if (!zone || !row.players) {
      continue;
    }
    const entry = active.get(key) || { zone, players: 0, instance: row.instance };
    entry.players += row.players;
    if (!row.instance) {
      entry.instance = 0;
    }
    active.set(key, entry);
  }
  return [...active.values()].sort((a, b) => b.players - a.players || zoneName(a.zone).localeCompare(zoneName(b.zone)));
}
