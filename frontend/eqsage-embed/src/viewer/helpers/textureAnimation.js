const absoluteTextureUrlPattern = /^(?:blob:|data:|https?:\/\/|\/)/i;

export const getMaterialBaseColorTexture = (material) =>
  material?.albedoTexture ??
  material?.diffuseTexture ??
  material?.getActiveTextures?.()[0] ??
  null;

export const resolveTextureAnimationFrameUrl = (baseTexture, frameName) => {
  const frame = `${frameName ?? ''}`.trim();
  if (!frame || absoluteTextureUrlPattern.test(frame)) {
    return frame;
  }

  const baseUrl = `${baseTexture?.url ?? baseTexture?.name ?? ''}`
    .split(/[?#]/, 1)[0]
    .replaceAll('\\', '/');
  const slashIndex = baseUrl.lastIndexOf('/');
  if (slashIndex >= 0 && !/^(?:blob:|data:)/i.test(baseUrl)) {
    return `${baseUrl.slice(0, slashIndex + 1)}${frame}`;
  }

  return `/eq/textures/${frame}`;
};

// Water sequences such as newwat1…24…2 play the same frames in reverse.
// Reuse the in-flight loads and texture objects, preserving every time step.
export const loadTextureAnimationFrames = (frames, base, loadFrame) => {
  const textures = new Map();
  return Promise.all(frames.map((frame, index) => {
    const name = String(frame).toLowerCase().replace(/\.(bmp|dds|png)$/, '');
    if (!index) textures.set(name, base);
    if (!textures.has(name)) {
      if (!/^[a-z0-9_-]+$/.test(name)) return null;
      textures.set(name, loadFrame(name));
    }
    return textures.get(name);
  }));
};

export const isTextureAnimationFrameReady = (texture) => {
  if (!texture) {
    return false;
  }
  if (typeof texture.isReady === 'function' && !texture.isReady()) {
    return false;
  }

  const internalTexture = texture.getInternalTexture?.() ?? texture._texture;
  return Boolean(
    internalTexture &&
    (internalTexture.isReady === undefined || internalTexture.isReady === true)
  );
};

export const applyTextureAnimationFrame = (targetTexture, frameTexture) => {
  if (
    !targetTexture ||
    targetTexture.isDisposed ||
    targetTexture._texture === null ||
    targetTexture._scene === null ||
    frameTexture?.isDisposed ||
    frameTexture?._scene === null ||
    !isTextureAnimationFrameReady(frameTexture)
  ) {
    return false;
  }

  const internalTexture =
    frameTexture.getInternalTexture?.() ?? frameTexture._texture;
  if (!internalTexture || targetTexture._texture === internalTexture) {
    return false;
  }
  targetTexture._texture = internalTexture;
  return true;
};
