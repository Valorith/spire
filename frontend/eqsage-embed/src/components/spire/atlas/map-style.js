// Some dungeons allow outdoor spells. Use their indoor palette regardless
// of the spell rules supplied by an individual game server.
const underground = new Set([
  'akanon', 'akheva', 'anguish', 'barter', 'bazaar', 'befallen', 'befallenb',
  'bertoxtemple', 'blackburrow', 'bloodmoon', 'brellstemple', 'cazicthule',
  'chapterhouse', 'coolingchamber', 'cryptofshade', 'crystallos', 'crystalshard',
  'delvea', 'delveb', 'dragoncrypt', 'dreadspire', 'eastsepulcher', 'felwitheb', 'freeportacademy',
  'freeportcityhall', 'freeporthall', 'freeportmilitia', 'freeportsewers',
  'frostcrypt', 'griegsend', 'grobb', 'guildlobby',
  'guardian', 'gukbottom', 'guktop', 'hateplane', 'highkeep', 'highpasskeep', 'hohonorb', 'kaladima',
  'kaladimb', 'karnor', 'kurn', 'mansion', 'morellcastle', 'neriaka', 'neriakb',
  'neriakc', 'neriakd', 'nexus', 'oggok', 'oldblackburrow', 'oldkaesoraa',
  'oldkaesorab', 'oldkurn', 'pojustice', 'provinggrounds', 'qcat', 'rathechamber',
  'resplendent', 'riftseekers', 'rubak', 'runnyeye', 'sebilis', 'shadowspine', 'shipworkshop',
  'skyshrine', 'steamfactory', 'stillmoona', 'stillmoonb', 'stonesnake', 'tacvi', 'templeveeshan',
  'thenest', 'thulehouse2', 'thulelibrary', 'thurgadina', 'thurgadinb', 'tipt',
  'tutoriala', 'tutorialb', 'underquarry', 'veeshan', 'velketor', 'vergalid', 'vxed',
  'well', 'westsepulcher',
]);
const instances = /^(?:guk[a-h]|(?:mir|mmc|ruj|tak)[a-j]|chambers[a-f]|dranik(?:hollows|catacombs|sewers)[a-c]|drachnidhive[a-c]?)$/;
const icy = new Set([
  'breedinggrounds', 'everfrost', 'permafrost', 'halas', 'iceclad', 'frozenshadow', 'eastwastes',
  'greatdivide', 'thurgadina', 'thurgadinb', 'sleeper', 'velketor', 'westwastes', 'frostcrypt',
  'icefall', 'valdeholm', 'crystalshard', 'eastwastesshard', 'kaelshard',
]);
const forest = new Set([
  'gfaydark', 'lfaydark', 'jaggedpine', 'nektulos', 'misty', 'kithicor', 'kithforest',
  'feerrott', 'feerrott2', 'emeraldjungle', 'burningwood', 'wakening', 'qrg', 'mistythicket',
  'nektulosa', 'oldkithicor', 'shadeweaver', 'crescent', 'mistmoore', 'stonebrunt',
  'hollowshade', 'fungalforest', 'warslikswood',
]);
const arid = /^(?:nro|sro|southro|northro|oasis|devastation|skyfire|overthere|roost|tak[a-j]|scarlet|twilight|umbral|tacvi|paineel)$/;
const volcanic = /^(?:lavastorm|soldung[abc]|solrotower|skyfire|pofire|grelleth|ashengate|lichencreep)$/;

export function mapStyle(zone) {
  const name = String(zone?.file_name || zone?.short_name || '').toLowerCase().replace(/\.(?:eqg|s3d|glb)$/, '');
  return {
    dungeon: underground.has(name) || instances.test(name) || zone?.castoutdoor === 0 || zone?.castoutdoor === '0',
    ice    : icy.has(name) || /^mir[a-j]$/.test(name),
    forest : forest.has(name),
    desert : arid.test(name),
    lava   : volcanic.test(name),
  };
}

// Normalize texture names the same way for raw archives and cached exports.
// Some volcanic zones use lava rock on all their mountains, e.g. Skyfire.
export function liquidInk(name) {
  if (/rock|wall|stone|ground|bank|bed|^slava$/i.test(name)) {
    return null;
  }
  if (/lava|magma/i.test(name)) {
    return 'lava';
  }
  if (/^w\d+$|water|ocean|river|stream|waves?|pond/i.test(name)) {
    return 'water';
  }
  return null;
}
