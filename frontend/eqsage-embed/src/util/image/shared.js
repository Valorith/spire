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

const pngCrc = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit++) {
    crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return crc;
});

function writePngChunk(png, offset, type, payload) {
  const view = new DataView(png.buffer, offset);
  view.setUint32(0, payload.length);
  view.setUint32(4, type);
  png.set(payload, offset + 8);
  let crc = -1;
  for (let i = offset + 4; i < offset + 8 + payload.length; i++) {
    crc = pngCrc[(crc ^ png[i]) & 255] ^ (crc >>> 8);
  }
  view.setUint32(8 + payload.length, ~crc);
}

// Encode straight RGBA directly. A canvas round trip premultiplies alpha,
// losing color under masks and rounding translucent pixels.
async function previewPng({ data, width, height }) {
  const stride = width * 4;
  const rows = new Uint8Array(data.length + height);
  rows.set(data.subarray(0, stride), 1); // First row uses filter 0 (None).
  for (let y = 1; y < height; y++) {
    const start = y * stride;
    let out = start + y;
    rows[out++] = 2; // PNG Up stores the difference from the row above.
    for (let i = start; i < start + stride; i++) {
      rows[out++] = data[i] - data[i - stride];
    }
  }

  const stream = new CompressionStream('deflate');
  const writer = stream.writable.getWriter();
  // Drain while writing so a full readable queue cannot block close().
  const [compressed] = await Promise.all([
    new Response(stream.readable).arrayBuffer(), writer.write(rows), writer.close(),
  ]);
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8; // bits per channel
  header[9] = 6; // RGBA
  const png = new Uint8Array(57 + compressed.byteLength);
  png.set([137, 80, 78, 71, 13, 10, 26, 10]);
  writePngChunk(png, 8, 0x49484452, header); // IHDR
  writePngChunk(png, 33, 0x49444154, new Uint8Array(compressed)); // IDAT
  writePngChunk(png, 45 + compressed.byteLength, 0x49454e44, []); // IEND
  return png;
}

async function texturePng(image, mime, preview) {
  const { width, height, data } = image.bitmap;
  // Limit transient scanline storage to 4 MiB of pixels per preview job.
  if (preview === true && typeof CompressionStream === 'function' && typeof Response === 'function' &&
      Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0 &&
      width * height <= 1024 * 1024 && data.length === width * height * 4) {
    try {
      return await previewPng(image.bitmap);
    } catch {
      // Some webviews expose the stream APIs without supporting deflate.
    }
  }
  return image.getBufferAsync(mime);
}

export async function parseTexture(name, shaderType, data, preview = false) {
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

      return await texturePng(img, Jimp.MIME_PNG, preview);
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

  return await texturePng(bmp, Jimp.MIME_PNG, preview);
}
