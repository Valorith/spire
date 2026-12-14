export const PREVIEW_MODEL_ALIASES = {
  b01: 'ship',
  b02: 'gns',
  b03: 'launch',
  bon: 'lskmesh',
  box: 'box01',
  brc: 'gnm',
  bse: 'ghu',
  cro: 'croc',
  cwb: 'cwbclockwork',
  cwg: 'gnm',
  cat: 'pum',
  dkf: 'huf',
  dkm: 'hum',
  epf: 'huf',
  eye: 'eey',
  fgg: 'frg',
  gbn: 'gob',
  ggy: 'gar',
  glc: 'glcgiantclockwork',
  ibr: 'ibrbrute',
  iks: 'ikm',
  i17: 'wagon',
  iwh: 'iwhpolysurf01',
  kbd: 'kob',
  mnr: 'min',
  mcr: 'rat',
  nym: 'huf',
  obj_blimp: 'obp_mansionisland',
  obp_meldrath: 'obj_island',
  pre: 'launch',
  rtn: 'rat',
  rpf: 'frg',
  ship: 'launch',
  ske: 'lskmesh',
  skl: 'lskmesh',
  sne: 'sna',
  spw: 'wol',
  tac: 'tacnew',
  tar: 'spi',
  tin: 'tindefault',
  tpn: 'tpnbod',
  wer: 'wolmesh',
  wol: 'wolmesh',
  wom: 'wolmesh',
  wur: 'wrm',
};

// Invisible Man and Invisible Man of Zomm have no visible character art.
// Use translucent, selectable guides only in the editor. Keep the race and
// gender on the original spawn, including when the client has no IVF file.
export const PREVIEW_INVISIBLE_ACTOR_GUIDES = {
  ivm: 'hum', ivf: 'huf', inv: 'hum', i23: 'hum',
};

// Race definitions can outlive the art shipped by a particular EverQuest
// client. Keep those spawns visible with a full, semantically close asset and
// report the substitution distinctly in the audit.
export const PREVIEW_CLIENT_FALLBACKS = {
  // Human review found several valid race definitions whose exact art is
  // absent or structurally incomplete in commonly shipped client archives.
  // Keep the review/zone surfaces useful with a visible semantic substitute;
  // the resolved-asset evidence still reports every substitution.
  abh: 'ghu',
  akf: 'ahf',
  ala: 'hum',
  alg: 'ghu',
  all: 'croc',
  alr: 'all',
  arm: 'rat',
  avi: 'avk',
  bac: 'fis',
  bar: 'pbr',
  bea: 'pbr',
  ber: 'btx',
  bff: 'huf',
  bfr: 'hum',
  bgf: 'huf',
  bgg: 'gob',
  bgm: 'hum',
  boat: 'launch',
  brf: 'bnm',
  bri: 'hum',
  cla: 'obj_sc_shella',
  // Several races define gender-specific codes but only ship a neutral
  // body or one gender. Use the matching race, retaining the actual code
  // on the spawn and reporting the displayed asset in the model inspector.
  cef: 'cen',
  cem: 'cen',
  cln: 'clm',
  cok: 'com',
  dia: 'trn',
  dlk: 'drk',
  drn: 'dra',
  dvf: 'dvm',
  ecs: 'hum',
  egf: 'egm',
  fam: 'faf',
  fan: 'sat',
  fpf: 'fpm',
  frf: 'frm',
  gdf: 'gdm',
  ghf: 'gef',
  ghm: 'gem',
  gof: 'gol',
  gsp: 'b06',
  hhf: 'hhm',
  hip: 'grf',
  hyd: 'mhy',
  iwb: 'iwm',
  kan: 'kam',
  mar: 'hum',
  msc: 'mhy',
  mif: 'mim',
  ngf: 'ngm',
  onf: 'onm',
  ont: 'box',
  pim: 'pif',
  ppoint: 'tpn',
  tpm: 'tpn',
  tpf: 'tpn',
  pys: 'potranqrock500',
  ref: 'rem',
  ren: 'rem',
  ron: 'hum',
  shf: 'shm',
  s01: 'tpn',
  scw: 'wol',
  srv: 'hum',
  trq: 'hum',
  tsf: 'tsm',
  uvk: 'gvk',
  vpf: 'vpm',
  vsg: 'kem',
  vsk: 'kem',
};

// Some legacy race codes live only inside a zone's character archive. The
// content inventory does not associate those older archives with every race,
// so previewing the NPC outside that zone needs a small source index.
export const PREVIEW_MODEL_SOURCE_FILES = {
  abh: ['frozenshadow_chr.s3d'],
  amp: ['poair_chr.s3d'],
  arm: ['beholder_chr.s3d'],
  bac: ['cabeast_chr.s3d'],
  bat: ['bat_chr.s3d'],
  bgg: ['fieldofbone_chr.s3d'],
  bix: ['acrylia_chr.s3d'],
  boat: ['global_chr.s3d'],
  brc: ['poinnovation_chr.s3d'],
  bri: ['global2_chr.s3d'],
  btm: ['arena_chr.s3d'],
  btp: ['bothunder_chr.s3d'],
  btx: ['codecay_chr.s3d'],
  bub: ['codecay_chr.s3d', 'podisease_chr.s3d'],
  buu: ['codecay_chr.s3d', 'podisease_chr.s3d'],
  caz: ['global2_chr.s3d'],
  ccd: ['necropolis_chr.s3d'],
  clg: ['poinnovation_chr.s3d'],
  coc: ['dreadlands_chr.s3d'],
  cok: ['thurgadinb2_chr.s3d', 'thurgadinb_2_chr.s3d'],
  com: ['greatdivide_chr.s3d'],
  cro: ['poeartha_chr.s3d'],
  cwb: ['poinnovation_chr.s3d'],
  den: ['befallen_chr.s3d'],
  der: ['airplane_chr.s3d'],
  diw: ['eastwastes_chr.s3d'],
  dml: ['charasis_chr.s3d'],
  dri: ['airplane_chr.s3d'],
  dru: ['cazicthule_chr2.s3d'],
  dsb: ['codecay_chr.s3d'],
  ena: ['frozenshadow_chr.s3d'],
  ero: ['global2_chr.s3d'],
  eye: ['global_chr.s3d'],
  fen: ['pofire_chr.s3d'],
  fro: ['cabeast_chr.s3d'],
  frt: ['feerrott_chr.s3d'],
  fsg: ['greatdivide_chr.s3d'],
  fug: ['echo_chr.s3d'],
  gal: ['dawnshroud_chr.s3d'],
  gem: ['erudnint_chr.s3d'],
  ghu: ['befallen_chr.s3d'],
  glc: ['poinnovation_chr.s3d'],
  gmf: ['acrylia_chr.s3d'],
  gmm: ['acrylia_chr2.s3d', 'acrylia_chr.s3d'],
  gmn: ['acrylia_chr.s3d'],
  gns: ['iceclad_chr.s3d'],
  goj: ['pojustice_chr.s3d'],
  gol: ['befallen_chr.s3d'],
  grg: ['airplane_chr.s3d'],
  gsp: ['oot_chr.s3d'],
  hag: ['frozenshadow_chr.s3d'],
  har: ['airplane_chr.s3d'],
  ikh: ['cabeast_chr.s3d'],
  iks: ['global4_chr.s3d'],
  imp: ['global2_chr.s3d'],
  inn: ['global2_chr.s3d'],
  isc: ['overthere_chr.s3d'],
  jub: ['poinnovation_chr.s3d'],
  kar: ['bothunder_chr.s3d'],
  ked: ['cauldron_chr.s3d'],
  kes: ['acrylia_chr.s3d'],
  kha: ['fungusgrove_chr.s3d'],
  // KOB is copied into many zone archives, but most copies contain geometry
  // without its mapped WER tracks. PoKnowledge carries the KOB skeleton plus
  // the complete nine-animation WER track set, so it must win deterministic
  // on-demand generation.
  kob: ['poknowledge_chr.s3d'],
  kop: ['codecay_chr.s3d'],
  // LAUNCH names a different ferry in each WLD. Use the barrel barge for
  // the standalone launch and the B03 substitute, even on an empty cache.
  launch: ['iceclad_chr.s3d'],
  lcr: ['dawnshroud_chr.s3d'],
  lep: ['codecay_chr.s3d'],
  lskmesh: ['global6_chr.s3d'],
  mar: ['hohonorb_chr.s3d', 'potimeb_chr.s3d', 'potimeb_chr2.s3d'],
  mer: ['cobaltscar_chr.s3d'],
  min: ['akanon_chr.s3d'],
  nbt: ['ponightmare_chr.s3d'],
  nmg: ['codecay_chr.s3d'],
  nmp: ['ponightmare_chr.s3d'],
  nmw: ['ponightmare_chr.s3d'],
  npt: ['ponightmare_chr.s3d'],
  owb: ['griegsend_chr.s3d'],
  peg: ['airplane_chr.s3d'],
  pir: ['akanon_chr.s3d'],
  qzt: ['poair_chr.s3d'],
  raz: ['potactics_chr.s3d'],
  rnb: ['griegsend_chr.s3d'],
  rth: ['poearthb_chr.s3d'],
  sar: ['potimeb_chr.s3d'],
  sca: ['global2_chr.s3d'],
  sce: ['bothunder_chr.s3d'],
  sch: ['griegsend_chr.s3d'],
  sde: ['eastwastes_chr.s3d'],
  sea: ['erudnext_chr.s3d'],
  ser: ['sseru_chr.s3d'],
  sgo: ['acrylia_chr.s3d'],
  skr: ['bothunder_chr.s3d'],
  slg: ['podisease_chr.s3d'],
  sma: ['poeartha_chr.s3d'],
  sol: ['global2_chr.s3d'],
  sow: ['griegsend_chr.s3d'],
  spb: ['hatesfury_chr.s3d'],
  spc: ['frozenshadow_chr.s3d'],
  spe: ['global4_chr.s3d'],
  sph: ['airplane_chr.s3d'],
  spl: ['poair_chr.s3d'],
  spr: ['griegsend_chr.s3d'],
  srg: ['pofire_chr.s3d'],
  sro: ['solrotower_chr.s3d'],
  srv: ['acrylia_chr.s3d', 'pofire_chr.s3d', 'solrotower_chr.s3d'],
  ssa: ['bothunder_chr.s3d'],
  ssk: ['burningwood_chr.s3d'],
  ssn: ['cabeast_chr.s3d'],
  sta: ['bothunder_chr.s3d'],
  suc: ['mseru_chr.s3d', 'overthere_chr.s3d'],
  svo: ['bothunder_chr.s3d'],
  swo: ['erudnext_chr.s3d'],
  taz: ['potactics_chr.s3d'],
  tbu: ['pojustice_chr.s3d'],
  tho: ['acrylia_chr.s3d'],
  tin: ['poinnovation_chr.s3d'],
  tmr: ['powater_chr.s3d'],
  tot: ['growthplane_chr.s3d', 'postorms_chr.s3d'],
  tri: ['global2_chr.s3d'],
  trt: ['nightmareb_chr.s3d'],
  tun: ['global2_chr.s3d'],
  udf: ['gunthak_chr.s3d'],
  val: ['potactics_chr.s3d'],
  vaz: ['potactics_chr.s3d'],
  vol: ['katta_chr.s3d'],
  vsf: ['frozenshadow_chr.s3d'],
  vsg: ['sharvahl_chr2.s3d', 'acrylia_chr2.s3d'],
  vsk: ['sharvahl_chr2.s3d'],
  vsm: ['frozenshadow_chr.s3d'],
  wer: ['global_chr.s3d'],
  wet: ['ponightmare_chr.s3d'],
  // The dedicated wolf file carries its own eleven clips. The newer
  // shared file contains just a pose for a different 68-bone skeleton.
  woe: ['woe_chr.s3d'],
  wolmesh: ['global6_chr.s3d'],
  wrb: ['potactics_chr.s3d'],
  wru: ['hohonora_chr.s3d'],
  wrw: ['potactics_chr.s3d'],
  xal: ['kaesora_chr.s3d'],
  xeg: ['poair_chr.s3d'],
  zbc: ['potimeb_chr.s3d'],
  zeb: ['potimeb_chr2.s3d', 'potimeb_chr.s3d'],
  zel: ['dawnshroud_chr.s3d'],
};

// These race entries use placeable meshes shipped in a zone archive. Only
// extract the requested prop and its own textures when previewing it.
export const PREVIEW_ZONE_OBJECT_SOURCES = {
  g00: ['globalgdb.eqg'],
  g01: ['globalgdb.eqg'],
  g02: ['globalgdb.eqg'],
  g03: ['globalgdb.eqg'],
  g04: ['globalgdb.eqg'],
  minipom200: ['greatdivide_obj2.s3d', 'templeveeshan_2_obj.s3d'],
  obj_blimp: ['mansion.eqg'],
  obj_island: ['poshadow.eqg'],
  obj_sc_shella: ['morellcastle.eqg'],
  obp_mansionisland: ['steamfontmts.eqg', 'mechanotus.eqg'],
  obp_meldrath: ['steamfontmts.eqg', 'dragonscale.eqg'],
  potranqrock500: ['hohonora_obj.s3d', 'potranquility_obj.s3d'],
  wagon: ['commons_obj.s3d', 'ecommons_obj.s3d', 'freporte_obj.s3d'],
};

export const getCharacterBodyModelVariation = (modelName, texture, helmTexture = 0) => {
  const normalizedModelName = `${modelName ?? ''}`.trim().toLowerCase();
  const normalizedTexture = Number(texture);
  // The fish archive stores whole fish as FISHE00 through FISHE03.
  if (normalizedModelName === 'fis') {
    const variant = Number(helmTexture);
    return [1, 2, 3].includes(variant) ? `fis0${variant}` : 'fis';
  }
  // The female Iksar spirit's base outfit is only transparent equipment
  // placeholders. Its spectral robe lives in the same archive as SIF01.
  if (normalizedModelName === 'sif' && !normalizedTexture) return 'sif01';
  if (!normalizedModelName || !Number.isFinite(normalizedTexture) || normalizedTexture < 10) {
    return normalizedModelName;
  }
  return `${normalizedModelName}${Number(`${Math.trunc(normalizedTexture)}`[0])
    .toString()
    .padStart(2, '0')}`;
};

export const getCharacterArchiveBaseModelName = (modelName) => {
  const normalizedModelName = `${modelName ?? ''}`.trim().toLowerCase();
  return normalizedModelName.match(
    /^([a-z0-9]{3})(?:(?:he)?\d{2})$/
  )?.[1] ?? normalizedModelName;
};

export const getCharacterSourceFamilyStem = (sourceFile) =>
  `${sourceFile ?? ''}`.trim().toLowerCase().match(
    /^(.*_chr)\d*\.s3d$/
  )?.[1] ?? null;

export const orderCharacterModelSourceFiles = (modelName, sourceFiles = []) => {
  const normalizedModelName = `${modelName ?? ''}`.trim().toLowerCase();
  const preferredSourceOrder = new Map(
    (PREVIEW_MODEL_SOURCE_FILES[normalizedModelName] ?? []).map(
      (sourceFile, index) => [`${sourceFile}`.toLowerCase(), index]
    )
  );
  const dedicatedSourcePattern = normalizedModelName
    // Classic player races store their authoritative assets in archives such
    // as globalhum_chr.s3d and globaldam_chr.s3d. Treat those exactly like a
    // race-local sdf_chr.s3d archive; otherwise generic global_chr.s3d can win
    // first and leave valid body regions backed by missing placeholder skins.
    ? new RegExp(`^(?:global)?${normalizedModelName}_chr\\d*\\.s3d$`, 'i')
    : null;
  return Array.from(new Set(sourceFiles
    .map((sourceFile) => `${sourceFile ?? ''}`.trim().toLowerCase())
    .filter(Boolean)))
    .sort((left, right) => {
      const leftDedicated = dedicatedSourcePattern?.test(left) === true;
      const rightDedicated = dedicatedSourcePattern?.test(right) === true;
      if (leftDedicated !== rightDedicated) {
        return leftDedicated ? -1 : 1;
      }
      const leftPreferred = preferredSourceOrder.get(left);
      const rightPreferred = preferredSourceOrder.get(right);
      if (leftPreferred !== undefined || rightPreferred !== undefined) {
        if (leftPreferred === undefined) return 1;
        if (rightPreferred === undefined) return -1;
        if (leftPreferred !== rightPreferred) return leftPreferred - rightPreferred;
      }
      return left.localeCompare(right, undefined, { numeric: true });
    });
};
