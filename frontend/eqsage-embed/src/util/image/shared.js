import { additiveAlpha, convertDDS2Jimp, textureAlphaMode } from 'sage-core/util/image-processing';
import 'jimp/browser/lib/jimp';

export const ShaderType = {
  Diffuse                        : 0,
  Transparent25                  : 1,
  Transparent50                  : 2,
  Transparent75                  : 3,
  TransparentAdditive            : 4,
  TransparentAdditiveUnlit       : 5,
  TransparentMasked              : 6,
  DiffuseSkydome                 : 7,
  TransparentSkydome             : 8,
  TransparentAdditiveUnlitSkydome: 9,
  Invisible                      : 10,
  Boundary                       : 11,
};

const fullAlphaToDoubleAlphaThreshold = 64;
const alphaShaderMap = {
  [ShaderType.Transparent25]           : 64,
  [ShaderType.Transparent50]           : 128,
  [ShaderType.TransparentSkydome]      : 128,
  [ShaderType.Transparent75]           : 192,
  [ShaderType.TransparentAdditive]     : 192,
  [ShaderType.TransparentAdditiveUnlit]: 192,
};

const shaderAlpha = (shader, r, g, b) =>
  shader === ShaderType.TransparentAdditive || shader === ShaderType.TransparentAdditiveUnlit
    ? additiveAlpha(r, g, b, alphaShaderMap[shader])
    : alphaShaderMap[shader];

export const normalizeTextureName = (name) =>
  name.toLowerCase().replace(/\.\w+$/, '.png');

export async function parseTexture(name, shaderType, data) {
  name = name.toLowerCase().replace(/\.\w+$/, '');
  // An archive entry named .bmp can be a PNG, including classic skeleton
  // replacements. Preserve its pixels and transparency without re-encoding.
  const header = new DataView(data);
  if (header.byteLength >= 8 && header.getUint32(0) === 0x89504e47 &&
      header.getUint32(4) === 0x0d0a1a0a) {
    return new Uint8Array(data);
  }
  // The browser build registers Jimp on the global object. Resolve it at call
  // time rather than capturing it during module initialization so dynamic
  // chunk ordering cannot permanently cache an undefined decoder.
  const Jimp = globalThis.Jimp; // eslint-disable-line
  if (!Jimp?.read || !Jimp?.MIME_PNG) {
    throw new Error('Browser texture decoder did not initialize');
  }

  if (header.byteLength >= 2 && header.getUint16(0, true) === 0x4d42) {
    try {
      const img = await Jimp.read(data);
      const pixels = img.bitmap.data;
      const isMasked = shaderType === ShaderType.TransparentMasked;
      const maskR = isMasked ? pixels[0] : 0;
      const maskG = isMasked ? pixels[1] : 0;
      const maskB = isMasked ? pixels[2] : 0;
      const maskA = isMasked ? pixels[3] : 0;
      const hasAlphaShader = Boolean(alphaShaderMap[shaderType]);
      const isDiffuse = shaderType === undefined || shaderType === ShaderType.Diffuse;

      for (let idx = 0; idx < pixels.length; idx += 4) {
        const r = pixels[idx];
        const g = pixels[idx + 1];
        const b = pixels[idx + 2];
        let alpha = pixels[idx + 3];

        if (isMasked) {
          if (r === maskR && g === maskG && b === maskB && alpha === maskA) {
            alpha = 0;
          }
        } else if (hasAlphaShader) {
          alpha = shaderAlpha(shaderType, r, g, b);
        } else if (isDiffuse) {
          alpha = 255;
        } else {
          const maxRgb = r > g ? (r > b ? r : b) : (g > b ? g : b);
          alpha =
            maxRgb <= fullAlphaToDoubleAlphaThreshold
              ? maxRgb
              : Math.min(
                  maxRgb + (maxRgb - fullAlphaToDoubleAlphaThreshold) * 2,
                  255
                );
        }

        pixels[idx + 3] = alpha;
      }

      return await img.getBufferAsync(Jimp.MIME_PNG);
    } catch (e) {
      console.warn('Error processing BMP:', e, name);
      return null;
    }
  }

  let decompressed;
  let dds;
  try {
    [decompressed, dds] = convertDDS2Jimp(new Uint8Array(data), name);
  } catch (e) {
    console.log('Error decompressing DDS', e);
    return null;
  }

  const w = dds.mipmaps[0].width;
  const h = dds.mipmaps[0].height;
  const bmp = new Jimp(w, h);
  const alphaMode = textureAlphaMode(decompressed);
  const unusedAlpha = shaderType === ShaderType.Diffuse && alphaMode === 'unused';
  const isMasked = shaderType === ShaderType.TransparentMasked;
  const useShaderAlpha = Boolean(alphaShaderMap[shaderType]) && alphaMode !== 'placeholder';
  const maskR = isMasked ? decompressed[0] : 0;
  const maskG = isMasked ? decompressed[1] : 0;
  const maskB = isMasked ? decompressed[2] : 0;
  const maskA = isMasked ? decompressed[3] : 0;

  // Copy RGBA pixels and apply vertical flip in a single pass, avoiding
  // per-pixel Jimp.scan callbacks and a second full-image flip pass.
  const dst = bmp.bitmap.data;
  const rowBytes = w * 4;
  for (let y = 0; y < h; y++) {
    const srcRow = y * rowBytes;
    const dstRow = (h - 1 - y) * rowBytes;
    for (let x = 0; x < rowBytes; x += 4) {
      const si = srcRow + x;
      const di = dstRow + x;
      const r = decompressed[si];
      const g = decompressed[si + 1];
      const b = decompressed[si + 2];
      let alpha = unusedAlpha ? 255 : decompressed[si + 3];

      if (isMasked) {
        if (r === maskR && g === maskG && b === maskB && alpha === maskA) {
          alpha = 0;
        }
      } else if (useShaderAlpha) {
        alpha = shaderAlpha(shaderType, r, g, b);
      }

      dst[di] = r;
      dst[di + 1] = g;
      dst[di + 2] = b;
      dst[di + 3] = alpha;
    }
  }

  return await bmp.getBufferAsync(Jimp.MIME_PNG);
}
