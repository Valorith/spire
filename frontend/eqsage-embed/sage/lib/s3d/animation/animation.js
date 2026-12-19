
// Shared WLD animations outlive the source archive. Store each track in
// one buffer instead of cloning two vectors and a record for every frame.
// Native tracks and JSON sidecars still use ordinary arrays. Readers only
// need length and at() while exporting the selected character.
class SharedFrames {
  constructor(frames) {
    this.length = frames.length;
    this.values = new Float32Array(this.length * 8);
    for (let i = 0; i < this.length; i++) {
      const { translation, rotation, scale } = frames[i];
      this.values.set(translation, i * 8);
      this.values.set(rotation, i * 8 + 3);
      // A missing WLD scale is distinct from zero.
      this.values[i * 8 + 7] = scale ?? NaN;
    }
  }

  at(index) {
    if (index < 0 || index >= this.length) return;
    const start = index * 8;
    const scale = this.values[start + 7];
    return {
      translation: this.values.subarray(start, start + 3),
      rotation: this.values.subarray(start + 3, start + 7),
      scale: Number.isNaN(scale) ? undefined : scale,
    };
  }
}

export function sharedCharacterAnimations(animations) {
  const tracks = new Map();
  const byName = entries => Object.fromEntries(Object.entries(entries).map(([name, track]) => {
    const def = track.trackDefFragment;
    if (!tracks.has(def)) tracks.set(def, { frames: new SharedFrames(def.frames) });
    return [name, { trackDefFragment: tracks.get(def), frameMs: track.frameMs }];
  }));
  return Object.fromEntries(Object.entries(animations).map(([name, clip]) => [name, {
    ...clip,
    tracks: byName(clip.tracks),
    tracksCleaned: byName(clip.tracksCleaned),
    tracksCleanedStripped: byName(clip.tracksCleanedStripped),
  }]));
}

export class Animation {
  animModelBase = '';
  /**
   * @type {Object.<string, TrackFragment>}
   */
  tracks = {};
  /**
   * @type {Object.<string, TrackFragment>}
   */
  tracksCleaned = {};
  /**
   * @type {Object.<string, TrackFragment>}
   */
  tracksCleanedStripped = {};
  frameCount = 0;
  animationTimeMs = 0;

  static CleanBoneName(boneName) {
    if (boneName === '') {
      return boneName;
    }

    const cleanedName = Animation.CleanBoneNameDag(boneName);
    return cleanedName.length === 0 ? 'root' : cleanedName;
  }

  static CleanBoneAndStripBase(boneName, modelBase) {
    let cleanedName = Animation.CleanBoneNameDag(boneName);

    // One Halas citizen joint retains its donor's prefix. Leaving it intact
    // makes the left arm use the bind pose through every shared animation.
    if (modelBase === 'hlf' && cleanedName === 'hufbi_l') return 'bi_l';

    if (cleanedName.startsWith(modelBase)) {
      cleanedName = cleanedName.slice(modelBase.length, cleanedName.length);
    }

    return cleanedName.length === 0 ? 'root' : cleanedName;
  }

  static CleanBoneNameDag(boneName) {
    if (boneName === '') {
      return boneName;
    }

    return boneName.toLowerCase().replace('_dag', '');
  }

  addTrack(track, pieceName, cleanedName, cleanStrippedName) {
    // Prevent overwriting tracks
    // Drachnid edge case
    if (this.tracks.hasOwnProperty(pieceName)) {
      return;
    }

    this.tracks[pieceName] = track;
    this.tracksCleaned[cleanedName] = track;
    this.tracksCleanedStripped[cleanStrippedName] = track;

    if (this.animModelBase === '' &&
            track.modelName !== '') {
      this.animModelBase = track.modelName;
    }

    if (track.trackDefFragment.frames.length > this.frameCount) {
      this.frameCount = track.trackDefFragment.frames.length;
    }

    const totalTime = track.trackDefFragment.frames.length * track.frameMs;

    if (totalTime > this.animationTimeMs) {
      this.animationTimeMs = totalTime;
    }
  }
}
