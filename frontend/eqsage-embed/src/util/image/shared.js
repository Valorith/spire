import { additiveAlpha, convertDDS2Jimp, textureAlphaMode } from 'sage-core/util/image-processing';

let jimpLoading = null;
async function loadJimp() {
  if (globalThis.Jimp?.read && globalThis.Jimp?.MIME_PNG) {
    return globalThis.Jimp;
  }
  jimpLoading ??= import('jimp/browser/lib/jimp').catch((error) => {
    jimpLoading = null;
    throw error;
  });
  await jimpLoading;
  if (!globalThis.Jimp?.read || !globalThis.Jimp?.MIME_PNG) {
    throw new Error('Browser texture decoder did not initialize');
  }
  return globalThis.Jimp;
}

// Fast pure-JS decoder for standard uncompressed 8/24/32-bit BI_RGB BMPs
// matching Jimp's bmp-js output ([R, G, B, 255]) so workers avoid loading the
// 2.5 MB Jimp bundle for classic EQ character textures. Returns null for rare
// BMP variants (RLE, bitfields, 1/4/16-bit, non-standard headers) so callers
// fall back to lazy Jimp.
function decodeUncompressedBmp(buffer) {
  if (buffer.byteLength < 54) return null;
  const view = new DataView(buffer);
  const pixelOffset = view.getUint32(10, true);
  const dibSize = view.getUint32(14, true);
  if (dibSize !== 40) return null;
  const width = view.getUint32(18, true);
  const rawHeight = view.getInt32(22, true);
  const planes = view.getUint16(26, true);
  const bpp = view.getUint16(28, true);
  const compress = view.getUint32(30, true);
  const colors = view.getUint32(46, true);
  if (planes !== 1 || compress !== 0 || (bpp !== 8 && bpp !== 24 && bpp !== 32)) return null;
  const bottomUp = rawHeight >= 0;
  const height = bottomUp ? rawHeight : -rawHeight;
  if (width <= 0 || height <= 0 || width * height > 1024 * 1024) return null;

  const bytes = new Uint8Array(buffer);
  const out = new Uint8Array(width * height * 4);
  if (bpp === 8) {
    const paletteCount = colors === 0 ? 256 : colors;
    const expectedOffset = 54 + paletteCount * 4;
    if (pixelOffset !== expectedOffset) return null;
    const rowPad = (4 - (width % 4)) & 3;
    const needed = expectedOffset + (width + rowPad) * height;
    if (buffer.byteLength < needed) return null;
    let pos = expectedOffset;
    for (let y = height - 1; y >= 0; y--) {
      const dstY = bottomUp ? y : height - 1 - y;
      let outPos = dstY * width * 4;
      for (let x = 0; x < width; x++) {
        const idx = bytes[pos++];
        if (idx < paletteCount) {
          const pOff = 54 + idx * 4;
          out[outPos++] = bytes[pOff + 2];
          out[outPos++] = bytes[pOff + 1];
          out[outPos++] = bytes[pOff];
          out[outPos++] = 255;
        } else {
          out[outPos++] = 255;
          out[outPos++] = 255;
          out[outPos++] = 255;
          out[outPos++] = 255;
        }
      }
      pos += rowPad;
    }
    return { data: out, width, height };
  }

  if (pixelOffset !== 54) return null;
  const bytesPerPixel = bpp >>> 3;
  const rowPad = bpp === 24 ? (width % 4) : 0;
  const needed = 54 + (width * bytesPerPixel + rowPad) * height;
  if (buffer.byteLength < needed) return null;
  let pos = 54;
  for (let y = height - 1; y >= 0; y--) {
    const dstY = bottomUp ? y : height - 1 - y;
    let outPos = dstY * width * 4;
    for (let x = 0; x < width; x++) {
      const b = bytes[pos++];
      const g = bytes[pos++];
      const r = bytes[pos++];
      if (bpp === 32) pos++;
      out[outPos++] = r;
      out[outPos++] = g;
      out[outPos++] = b;
      out[outPos++] = 255;
    }
    pos += rowPad;
  }
  return { data: out, width, height };
}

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

const pngCrc0 = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit++) {
    crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return crc;
});
const pngCrc1 = Uint32Array.from({ length: 256 }, (_, i) => (pngCrc0[i] >>> 8) ^ pngCrc0[pngCrc0[i] & 255]);
const pngCrc2 = Uint32Array.from({ length: 256 }, (_, i) => (pngCrc1[i] >>> 8) ^ pngCrc0[pngCrc1[i] & 255]);
const pngCrc3 = Uint32Array.from({ length: 256 }, (_, i) => (pngCrc2[i] >>> 8) ^ pngCrc0[pngCrc2[i] & 255]);

function writePngChunk(png, offset, type, payload) {
  const view = new DataView(png.buffer, offset);
  const len = payload.length;
  view.setUint32(0, len);
  view.setUint32(4, type);
  png.set(payload, offset + 8);
  let crc = -1;
  let i = offset + 4;
  const end = offset + 8 + len;
  for (; i + 4 <= end; i += 4) {
    crc ^= png[i] | (png[i + 1] << 8) | (png[i + 2] << 16) | (png[i + 3] << 24);
    crc = pngCrc3[crc & 255] ^ pngCrc2[(crc >>> 8) & 255] ^ pngCrc1[(crc >>> 16) & 255] ^ pngCrc0[crc >>> 24];
  }
  for (; i < end; i++) {
    crc = pngCrc0[(crc ^ png[i]) & 255] ^ (crc >>> 8);
  }
  view.setUint32(8 + len, ~crc);
}

const canEncodePreviewPng = (width, height, preview) =>
  preview === true && typeof CompressionStream === 'function' && typeof Response === 'function' &&
  Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0 &&
  width * height <= 1024 * 1024;

async function encodePngRows(rows, width, height) {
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
  return encodePngRows(rows, width, height);
}

async function texturePng(image, mime, preview) {
  const { width, height, data } = image.bitmap;
  // Limit transient scanline storage to 4 MiB of pixels per preview job.
  if (canEncodePreviewPng(width, height, preview) && data.length === width * height * 4) {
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
  if (header.byteLength >= 2 && header.getUint16(0, true) === 0x4d42) {
    try {
      const applyBmpAlpha = (pixels) => {
        const isMasked = shaderType === ShaderType.TransparentMasked;
        const maskR = isMasked ? pixels[0] : 0;
        const maskG = isMasked ? pixels[1] : 0;
        const maskB = isMasked ? pixels[2] : 0;
        const maskA = isMasked ? pixels[3] : 0;
        const hasAlphaShader = Boolean(alphaShaderMap[shaderType]);
        const isDiffuse = shaderType === undefined || shaderType === ShaderType.Diffuse;
        let anyOpaque = false;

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

          if (alpha !== 0) anyOpaque = true;
          pixels[idx + 3] = alpha;
        }
        return !anyOpaque;
      };

      const fastBmp = preview === true ? decodeUncompressedBmp(data) : null;
      if (fastBmp && canEncodePreviewPng(fastBmp.width, fastBmp.height, preview)) {
        try {
          const allTransparent = applyBmpAlpha(fastBmp.data);
          const png = await previewPng(fastBmp);
          Object.defineProperty(png, '_allTransparent', { value: allTransparent });
          return png;
        } catch {
          // Fall back to Jimp when deflate is unavailable.
        }
      }

      const Jimp = await loadJimp();
      const img = await Jimp.read(data);
      applyBmpAlpha(img.bitmap.data);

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
  const alphaMode = textureAlphaMode(decompressed);
  const unusedAlpha = shaderType === ShaderType.Diffuse && alphaMode === 'unused';
  const isMasked = shaderType === ShaderType.TransparentMasked;
  const useShaderAlpha = Boolean(alphaShaderMap[shaderType]) && alphaMode !== 'placeholder';
  const maskR = isMasked ? decompressed[0] : 0;
  const maskG = isMasked ? decompressed[1] : 0;
  const maskB = isMasked ? decompressed[2] : 0;
  const maskA = isMasked ? decompressed[3] : 0;
  const rowBytes = w * 4;

  // Fast preview path: fuse vertical flip, alpha rules and PNG Up filter
  // directly into the scanline buffer without allocating a Jimp bitmap.
  if (canEncodePreviewPng(w, h, preview) && decompressed.length >= w * h * 4) {
    try {
      const rows = new Uint8Array(w * h * 4 + h);
      let prev = new Uint8Array(rowBytes);
      let curr = new Uint8Array(rowBytes);
      let anyOpaque = !unusedAlpha && !isMasked && !useShaderAlpha
        ? alphaMode === 'sampled'
        : false;
      for (let dstY = 0; dstY < h; dstY++) {
        const srcRow = (h - 1 - dstY) * rowBytes;
        const outBase = dstY * (rowBytes + 1);
        if (!unusedAlpha && !isMasked && !useShaderAlpha) {
          curr.set(decompressed.subarray(srcRow, srcRow + rowBytes));
        } else {
          for (let x = 0; x < rowBytes; x += 4) {
            const si = srcRow + x;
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
            if (alpha !== 0) anyOpaque = true;
            curr[x] = r;
            curr[x + 1] = g;
            curr[x + 2] = b;
            curr[x + 3] = alpha;
          }
        }
        if (dstY === 0) {
          rows[outBase] = 0;
          rows.set(curr, outBase + 1);
        } else {
          rows[outBase] = 2;
          const out = outBase + 1;
          for (let x = 0; x < rowBytes; x++) {
            rows[out + x] = curr[x] - prev[x];
          }
        }
        const swap = prev;
        prev = curr;
        curr = swap;
      }
      const png = await encodePngRows(rows, w, h);
      Object.defineProperty(png, '_allTransparent', { value: !anyOpaque });
      return png;
    } catch {
      // Fall back to Jimp when deflate is unavailable.
    }
  }

  const Jimp = await loadJimp();
  const bmp = new Jimp(w, h);
  // Copy RGBA pixels and apply vertical flip in a single pass, avoiding
  // per-pixel Jimp.scan callbacks and a second full-image flip pass.
  const dst = bmp.bitmap.data;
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
