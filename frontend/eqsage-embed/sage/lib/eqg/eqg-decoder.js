/* eslint-disable */

import { Zone } from "./zone/zone";
import { ZoneData } from "./zone/v4-zone";
import { Model, Animation, Lit } from "./model/model";
import { MDS } from "./model/mds";
import { characterMod, readSkinLayout, skinModels } from "./model/skin-layout";
import { Eco } from "./eco/eco";
import { PFSArchive } from "../pfs/pfs";
import { createAssetWriter, getEQRootDir } from "../util/fileHandler";
import { archiveYield } from "../util/archive-yield";
import { globals } from "../globals";

const getImageProcessor = async () => {
  if (globals.characterWorker) return globals.characterWorker;
  if (typeof window !== 'undefined' && window.imageProcessor) {
    return window.imageProcessor;
  }
  const { imageProcessor } = await import('../../../src/util/image/image-processor');
  return imageProcessor;
};

// Read just the referenced bitmaps when an archive depends on another
// character or zone. Do not export the neighbor's models or terrain.
const sharedTextures = new Map([
  ['alg.eqg', ['ala.eqg', 'c_ala_bd_s24_c.dds', 'c_ala_bd_s24_n.dds']],
  ['g05.eqg', ['globalgdb.eqg', 'c_gdb_flag1_s00_m00_n.dds']],
  ['lu2.eqg', ['luc.eqg', 'shadow-luclin4.dds']],
  ['lu3.eqg', ['luc.eqg', 'shadow-luclin4.dds']],
  ['cryptofshade.eqg', ['hillsofshade.eqg', 'di_hill_grass_muddy.dds']],
  ['valdeholm.eqg', ['icefall.eqg', 'di_sotg_ground_smooth.dds']],
]);

export class EQGDecoder {
  #options = {
    forceWrote: false,
  };
  /** @type {import('../model/file-handle').EQFileHandle} */
  #fileHandle = null;

  /**
   * @type {Zone}
   */
  zone = null;

  /**
   * @type {Object.<string, import('./model/model').Model>}
   */
  models = {};

  /**
   * @type {Object.<string, import('./model/model').Animation>}
   */
  animations = {};

   /**
   * @type {Object.<string, import('./model/model').Lit>}
   */
  lits = {};

  /**
   * @type {Object.<string, import('./eco/eco').Eco>}
   */
  eco = {};

  /**
   * @type {ZoneData}
   */
  zoneData = null;

  /**
   *
   * @type {PFSArchive}
   */
  pfsArchive;

  constructor(fileHandle, options = {}) {
    this.#fileHandle = fileHandle;
    this.assetWriter = options.assetWriter ?? createAssetWriter(fileHandle?.rootFileHandle);
    this.yieldIfBusy = archiveYield(this.assetWriter);
    this.#options = options;
  }

  get name() {
    return this.#fileHandle.name;
  }

  get options() {
    return this.#options;
  }

  // Props and creatures often reuse generic names (e.g. rope3_c) for
  // different bitmaps. Only scope images actually supplied by this archive.
  modelImages = new Map();

  async processBuffer(name, arrayBuffer, skipImages = false) {
    this.assetWriter.assertCurrent();
    this.pfsArchive = new PFSArchive();
    if (!this.pfsArchive.openFromFile(arrayBuffer)) {
      throw new Error(`Invalid or incomplete archive ${name}`);
    }
    const images = [];
    this.files = {};
    const object = this.#options.eqgObjectModel;
    const archive = name.toLowerCase().replace(/\.eqg$/, '');
    const characterPrefix = `c_${archive.replace(/^global/, '')}_`;
    const imageName = (file) => {
      if (!object && !this.#options.targetCharacter) return file;
      const stem = file.slice(0, -4);
      if (stem.startsWith(characterPrefix) || stem.startsWith(`${archive}_`)) return file;
      const scoped = `${archive}__${stem}`;
      this.modelImages.set(stem, scoped);
      return scoped + file.slice(-4);
    };
    if (object) {
      // The archive may contain an entire zone. Read only the selected MOD
      // and its referenced bitmaps, without loading terrain or other props.
      const file = `${object}.mod`;
      if (!this.pfsArchive.files.has(file)) return;
      const model = new Model(this.pfsArchive.getFile(file), this.#fileHandle, file);
      this.models[file] = model;
      // The five guild banners share an archive, each with its own rig.
      if (model.bones.length) {
        for (const name of this.pfsArchive.files.keys()) {
          if (!name.endsWith(`_${object}.ani`)) continue;
          const animation = new Animation(this.pfsArchive.getFile(name), this.#fileHandle, name);
          this.animations[animation.name] = animation;
        }
      }
      const textures = new Set(model.geometry.mats.flatMap((material) =>
        material.properties.filter((prop) => prop.type === 2 && prop.valueS)
          .map((prop) => prop.valueS.toLowerCase())));
      for (const name of textures) {
        if (!this.pfsArchive.files.has(name)) continue;
        if (/\.(dds|bmp)$/.test(name)) {
          images.push({ name: imageName(name), data: this.pfsArchive.getFile(name).buffer });
        }
      }
      const imageProcessor = await getImageProcessor();
      await imageProcessor.parseImages(images, { writer: this.assetWriter, forceWrite: this.#options.forceWrite });
      return;
    }
    const reuseTextures = skipImages && this.#options.eqgSkinModel && !this.#options.rawImageWrite;
    for (const fileName of this.pfsArchive.files.keys()) {
      await this.yieldIfBusy();
      if (reuseTextures && /\.(?:bmp|dds|png)$/.test(fileName)) {
        // A deferred MDS body uses textures written by the base export.
        // LAY only tests membership. Keep the same scoped material aliases.
        this.files[fileName] = true;
        imageName(fileName);
        continue;
      }
      this.files[fileName] = this.pfsArchive.getFile(fileName);
      if (fileName.endsWith(".lit")) {
        const lit = new Lit(
          this.files[fileName],
          this.#fileHandle,
          fileName
        );
        this.lits[lit.name] = lit;

      }
      if (fileName.endsWith(".zon")) {
        this.zone = Zone.Factory(
          this.files[fileName],
          this.#fileHandle,
          fileName,
          this.files
        );
      }

      if (fileName.endsWith(".ani")) {
        const ani = new Animation(
          this.files[fileName],
          this.#fileHandle,
          fileName
        );
        this.animations[ani.name] = ani;
      }

      if (fileName.endsWith(".mod") || fileName.endsWith(".ter")) {
        const model = new Model(
          this.files[fileName],
          this.#fileHandle,
          fileName
        );
        this.models[model.name] = model;
      }

      if (fileName.endsWith(".bmp") || fileName.endsWith(".dds")) {
        images.push({ name: imageName(fileName), data: this.files[fileName].buffer });
        if (this.#options.rawImageWrite) {
          await this.assetWriter.write('textures', fileName
            .replace('.bmp', '.dds').toLowerCase(), this.files[fileName].buffer);
        }
        continue;
      }
      if (fileName.endsWith('.png') && !skipImages) {
        await this.assetWriter.write('textures', imageName(fileName), this.files[fileName]);
      }
      if (fileName.endsWith(".eco")) {
        this.eco[fileName.replace(".eco", "")] = new Eco(this.files[fileName]);
      }
      if (fileName.endsWith(".mds")) {
        // LODs reuse the same piece names. Do not replace full-resolution
        // meshes with a lower detail variant encountered later in the PFS.
        const fullName = fileName.replace(/_lod\d+\.mds$/i, '.mds');
        if (fileName !== fullName && this.pfsArchive.files.has(fullName)) continue;
        const mds = new MDS(
          this.files[fileName],
          this.#fileHandle,
          fileName
        );
        for (const { name, model } of mds.models) {
          this.models[name] = model;
        }
      }
      if (fileName.endsWith('.txt')) {
        //console.log('Txt', fileName)
      }
    }

    const archiveModelName = this.#fileHandle.name.toLowerCase();
    const canonicalModName = `${archiveModelName}.mod`;
    if (!this.models[canonicalModName] && !this.models[archiveModelName]) {
      const escapedArchiveModelName = archiveModelName.replace(
        /[.*+?^${}()|[\]\\]/g,
        '\\$&'
      );
      const embeddedArchiveCodePattern = new RegExp(
        `(?:^|_)${escapedArchiveModelName}(?:_|\\d|\\.)`,
        'i'
      );
      const canonicalCandidate = Object.entries(this.models).find(
        ([modelName]) =>
          modelName.endsWith('.mod') &&
          embeddedArchiveCodePattern.test(modelName)
      );
      if (canonicalCandidate) {
        this.models[canonicalModName] = canonicalCandidate[1];
      }
    }

    // Tiled terrain has a matching .zon header. Archives can also contain
    // switch lists and backup water definitions with the .dat extension.
    // Old Commonlands uses the commonlands.zon / commonlands.dat pair.
    for (const key of this.pfsArchive.files.keys()) {
      if (this.zone?.header?.version === 4 && key.endsWith('.dat')) {
        const header = key.slice(0, -4) + '.zon';
        if (!this.pfsArchive.files.has(header)) continue;
        this.zoneData = new ZoneData(this.files[key], this.#fileHandle, key, this.zone);
        break;
      }
    }
    console.log(`Processed - ${name}`);
    const [source, ...textures] = sharedTextures.get(name.toLowerCase()) ?? [];
    const missing = textures.filter(texture => !this.files[texture]);
    if (source && !skipImages && missing.length) {
      const file = await getEQRootDir()?.getFileHandle(source).catch(() => null);
      if (file) {
        const shared = new PFSArchive();
        shared.openFromFile(await (await file.getFile()).arrayBuffer());
        for (const texture of missing) {
          if (!shared.files.has(texture)) continue;
          this.files[texture] = shared.getFile(texture);
          images.push({ name: texture, data: this.files[texture].buffer });
        }
      }
    }
    if (globals.characterWorker && !this.zone) {
      // The character export needs only LAY data and membership checks.
      // Retain names in the same form as a deferred skin conversion.
      this.pfsArchive = null;
      for (const file of Object.keys(this.files)) {
        if (!file.endsWith('.lay')) this.files[file] = true;
      }
    }
    console.log(`Images queued for conversion: ${images.length}`);
    if (this.#options.rawImageWrite) {
      console.log('Using raw image write');
    } else if (!skipImages) {
      const imageProcessor = await getImageProcessor();
      await imageProcessor.parseImages(images, { writer: this.assetWriter, forceWrite: this.#options?.forceWrite });
      console.log("Done processing images");
    }
  }

  /**
   *
   * @param {FileSystemHandle} file
   */
  async processEQG(file, skipImages = false) {
    console.log("handle eqg", file.name);

    const arrayBuffer = await file.arrayBuffer();
    await this.processBuffer(file.name, arrayBuffer, skipImages);
  }

  /**
   *
   * @param {import('./common/models').PlaceableGroup} p
   */
  async writeModels(modelFile, mod, destination) {
    const { writeModels } = await import("./gltf-export/common");
    return writeModels.apply(this, [
      modelFile,
      mod,
      destination,
    ]);
  }

  async export() {
    if (this.#options.eqgObjectModel) {
      const file = `${this.#options.eqgObjectModel}.mod`;
      if (!this.models[file]) return false;
      await this.writeModels(file, this.models[file], 'models');
      return true;
    }
    if (!this.zone) {
      const destination = this.#options.modelDestination ?? 'models';
      if (destination === 'models') {
        const archive = this.name.toLowerCase();
        this.skinLayout = readSkinLayout(this.files, archive);
        this.skinModels = skinModels(this.skinLayout, this.models, archive);
        const prefix = `${archive}he`;
        const helms = Object.keys(this.models)
          .filter(name => name.startsWith(prefix) && /^\d{2}$/.test(name.slice(prefix.length)))
          .map(name => Number(name.slice(prefix.length)));
        this.helmOptions = helms.length ? helms : undefined;
        // Each MDS body carries a complete copy of the animation set. For
        // individual character requests, compile other bodies on first use.
        const skin = this.#options.eqgSkinModel;
        if (skin) {
          if (!this.models[skin] || !Object.values(this.skinModels ?? {}).includes(skin)) return false;
          await this.writeModels(skin, this.models[skin], destination);
          return true;
        }
        const mod = characterMod(this.models, archive);
        if (mod) {
          await this.writeModels(archive, mod, destination);
          return true;
        }
      }
      const deferredBodies = new Set(this.#options.targetCharacter === this.name.toLowerCase()
        ? Object.values(this.skinModels ?? {}) : []);
      for (const [name, mod] of Object.entries(this.models)) {
        if (name !== this.name.toLowerCase() && deferredBodies.has(name)) continue;
        if (!name.includes('ter_')) {
          await this.writeModels(name, mod, destination);
        }
      }
      return true;
    }
    if (this.zone?.header?.version === 4) {
      const { exportv4 } = await import("./gltf-export/v4");
      return exportv4.apply(this, [`${this.#fileHandle.name}`]);
    }
    const { exportv3 } = await import("./gltf-export/v3");
    return exportv3.apply(this, [`${this.#fileHandle.name}`]);
  }

  async process() {
    console.log("process", this.#fileHandle.name);
    const micro = performance.now();

    for (const file of this.#fileHandle.fileHandles) {
      const extension = file.name.split(".").pop().toLowerCase();
      switch (extension) {
        case "eqg":
          await this.processEQG(file, !!this.#options.eqgSkinModel);
          break;
        case "txt":
          if (file.name.endsWith('_assets.txt') && !this.#options.skipSubload) {
            const contents = (await file.text()).split(/\r?\n/);
            for (const entry of contents) {
              const line = entry.trim();
              if (line.toLowerCase().endsWith('.eqg')) {
                console.log(`Loading dependent asset ${line}`);
                try {
                  const dir = getEQRootDir();
                  const fh = await dir.getFileHandle(line).then(f => f.getFile());
                  await this.processEQG(fh);
                  await this.yieldIfBusy();
                } catch(e) {
                  console.log(`Error loading dependent asset`, e);
                }
              }
            }
          }
          break;
        case "s3d":
          break;
        case "eff":
          break;
        case "xmi":
          break;
        case "emt":
          break;
        case "zon":
          this.zone = this.zone || Zone.Factory(
            new Uint8Array(await file.arrayBuffer()),
            this.#fileHandle,
            file.name,
            []
          );
          break;
        default:
          console.warn(
            `Unhandled extension for ${this.#fileHandle.name} - ${extension}`
          );
      }
    }
    console.log(
      `Took ${((performance.now() - micro) / 1000).toFixed(4)} seconds.`
    );
  }
}
