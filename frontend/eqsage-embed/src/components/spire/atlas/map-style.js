// Some dungeons allow outdoor spells. Use their indoor palette regardless
// of the spell rules supplied by an individual game server.
const underground = new Set([
  'akanon', 'akheva', 'anguish', 'arthicrex', 'ashengate', 'barter', 'bazaar', 'befallen', 'befallenb',
  'bertoxtemple', 'blackburrow', 'bloodmoon', 'bothunder', 'brellsarena', 'brellsrest',
  'brellstemple', 'cazicthule', 'chapterhouse', 'cityofbronze', 'convorteum', 'coolingchamber',
  'corathus', 'corathusa', 'corathusb', 'cryptofshade', 'crystal', 'crystallos', 'crystalshard',
  'delvea', 'delveb', 'devastationa', 'discord', 'discordtower', 'dragoncrypt', 'dragonscaleb',
  'dreadspire', 'eastkorlach', 'eastkorlacha', 'eastsepulcher', 'elddara', 'erudnint',
  'fhalls', 'foundation', 'freeportacademy', 'freeportarena', 'freeportcityhall', 'freeporthall',
  'freeportmilitia', 'freeportsewers', 'freeporttemple', 'freeporttheater', 'frostcrypt',
  'fungusgrove', 'griegsend', 'grobb', 'guardian', 'guildhall', 'guildlobby', 'gukbottom',
  'guktop', 'gyrospireb', 'gyrospirez', 'harbingers', 'hateplane', 'hateplaneb', 'highkeep',
  'highpasskeep', 'hohonorb', 'illsalin', 'illsalina', 'illsalinb', 'illsalinc', 'kael',
  'kaelshard', 'kaladima', 'kaladimb', 'karnor', 'korascian', 'kurn', 'lichencreep', 'mansion',
  'mechanotus', 'miragulmare', 'mischiefplane', 'morellcastle', 'necropolis', 'neriaka', 'neriakb',
  'neriakc', 'neriakd', 'nexus', 'oggok', 'oldblackburrow', 'oldkaesoraa', 'oldkaesorab',
  'oldkurn', 'paludal', 'pellucid', 'pojustice', 'potimeb', 'provinggrounds', 'qcat', 'ragea',
  'rathechamber', 'resplendent', 'riftseekers', 'rubak', 'runnyeye', 'sebilis', 'sepulcher',
  'shadowhaven', 'shadowrest', 'shadowspine', 'shiningcity', 'shipworkshop', 'silyssar', 'sirens',
  'skylance', 'skyshrine', 'sleeper', 'sncrematory', 'snlair', 'snplant', 'snpool', 'solteris',
  'somnium', 'ssratemple', 'steamfactory', 'stillmoona', 'stillmoonb', 'stonesnake', 'tacvi',
  'takishruinsa', 'templeveeshan', 'thalassius', 'theatera', 'thedeep', 'thenest', 'thulehouse1',
  'thulehouse2', 'thulelibrary', 'thurgadina', 'thurgadinb', 'tipt', 'toskirakk', 'tutoriala',
  'tutorialb', 'underquarry', 'veeshan', 'velketor', 'vergalid', 'vexthal', 'vxed',
  'weddingchapel', 'weddingchapeldark', 'well', 'westkorlach', 'westkorlacha', 'westkorlachb',
  'westkorlachc', 'westsepulcher',
]);
const instances = /^(?:guk[a-h]|(?:mir|mmc|ruj|tak)[a-j]|chambers[a-f]|dranik(?:hollows|catacombs|sewers)[a-c]|drachnidhive[a-c]?)$/;
const icy = new Set([
  'breedinggrounds', 'cobaltscar', 'crystal', 'crystalshard', 'eastwastes', 'eastwastesshard',
  'everfrost', 'frostcrypt', 'frozenshadow', 'greatdivide', 'halas', 'iceclad', 'icefall',
  'kael', 'kaelshard', 'permafrost', 'skyshrine', 'sleeper', 'stillmoonb', 'thurgadina',
  'thurgadinb', 'valdeholm', 'velketor', 'westwastes',
]);
const forest = new Set([
  'beastdomain', 'burningwood', 'crescent', 'elddar', 'emeraldjungle', 'eviltree', 'feerrott',
  'feerrott2', 'fungalforest', 'gfaydark', 'grimling', 'growthplane', 'hollowshade', 'jaggedpine',
  'kithforest', 'kithicor', 'lfaydark', 'mistmoore', 'misty', 'mistythicket', 'nektulos',
  'nektulosa', 'oldkithicor', 'poair', 'postorms', 'potranquility', 'povalor', 'qrg', 'shadeweaver',
  'stonebrunt', 'tox', 'toxxulia', 'trakanon', 'twilight', 'wakening', 'warslikswood',
]);
const wetland = new Set([
  'feerrott', 'feerrott2', 'innothule', 'innothuleb', 'moors', 'podisease', 'swampofnohope',
]);
const darkForest = new Set([
  'hollowshade', 'kithforest', 'kithicor', 'lopingplains', 'mistmoore', 'nektulos',
  'nektulosa', 'oldkithicor', 'ponightmare', 'shadeweaver', 'unrest',
]);
const jungle = new Set([
  'cazicthule', 'citymist', 'emeraldjungle', 'trakanon', 'warslikswood',
]);
const submerged = new Set([
  'kedge', 'powater', 'sirens', 'thalassius',
]);
const redArid = new Set([
  'mesa', 'scarlet',
]);
const ashenGround = new Set([
  'devastation', 'dranik', 'umbral',
]);
const bloodSea = new Set([
  'potorment',
]);
const crystalCaverns = new Set([
  'crystallos', 'pellucid',
]);
const arid = /^(?:nro|sro|southro|northro|oasis|skyfire|roost|tak[a-j]|takishruins|scarlet|tacvi|atiiki|sunderock|fieldofbone|oldfieldofbone|mesa)$/;
const volcanic = /^(?:lavastorm|soldung[abc]|solrotower|soltemple|skyfire|burningwood|pofire|ashengate|lichencreep|broodlands|delve[ab]|veeshan)$/;

export function mapStyle(zone) {
  const name = String(zone?.file_name || zone?.short_name || '').toLowerCase().replace(/\.(?:eqg|s3d|glb)$/, '');
  return {
    dungeon   : underground.has(name) || instances.test(name) || zone?.castoutdoor === 0 || zone?.castoutdoor === '0',
    ice       : icy.has(name) || /^mir[a-j]$/.test(name),
    forest    : forest.has(name) || jungle.has(name) || darkForest.has(name),
    darkForest: darkForest.has(name),
    jungle    : jungle.has(name),
    swamp     : wetland.has(name),
    underwater: submerged.has(name),
    desert    : arid.test(name),
    redDesert : redArid.has(name),
    ashen     : ashenGround.has(name),
    blood     : bloodSea.has(name),
    crystal   : crystalCaverns.has(name),
    lava      : volcanic.test(name),
  };
}

// Normalize texture names the same way for raw archives and cached exports.
// Guard architectural and terrain compounds first so textures like LavaBrick,
// lava_rock_ground01, riverbanks and water walls stay solid surfaces.
const solidSurface = /rock|wall|wal(?:\d|$)|wll|stone|ground|grnd|gnd|bank|bed|brick|brik|floor|flor|flo\d|ceil|ciel|roof|tile|wood|trim|step|stair|door|pillar|arch|pipe|metal|statue|carpet|rug|sign|moss|^slava$/i;

export function liquidInk(name) {
  if (solidSurface.test(name)) {
    return null;
  }
  if (/lava|magma|^(?:hl|l)fall\d*$|^newlav\d*$/i.test(name)) {
    return 'lava';
  }
  if (/^w\d+(?:anim\d*)?$|water|ocean|river|stream|waves?|pond|^(?:icy|gnew|new|b|grn|fake)w(?:at|tr)\d*$|^wf\d+s$|^(?:cd_|niwtr|bhnwtr)?falls?\d*$|^niwtrfl\d*$|^bhnwtrfl/i.test(name)) {
    return 'water';
  }
  return null;
}

export function isRoofMaterial(name) {
  return /roof|thatch|shingle|ceil|ciel|celing|celina|clng|cling|rooc\d*|(?:brown|sfar|now)rf\d*$|rof\d*$/i.test(name);
}
