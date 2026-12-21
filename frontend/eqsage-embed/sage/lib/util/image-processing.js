import dxt from 'dxt-js';

const DDPF_FOURCC = 0x4;
const DDPF_RGB = 0x40;
const DDSD_PITCH = 0x8;
const DDSCAPS2_CUBEMAP = 0x200;
const DDSCAPS2_ALL_FACES = 0xfc00;
const DDS_HEADER_BYTES = 128;

// Some opaque WLD materials (e.g. GAL) store real color in a DXT5 image
// with an unused, zeroed alpha plane. Flat, fully transparent placeholders
// must remain transparent so equipment can expose the player skin.
export function textureAlphaMode(pixels) {
  let varied = false;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] !== 0) return 'sampled';
    varied ||= pixels[i] !== pixels[0] || pixels[i + 1] !== pixels[1] || pixels[i + 2] !== pixels[2];
  }
  return varied ? 'unused' : 'placeholder';
}

// glTF BLEND has no additive mode. In additive artwork black contributes
// no light, so keep the black outside a wing transparent in the preview.
export function additiveAlpha(red, green, blue, opacity) {
  return Math.min(opacity, 3 * Math.max(red, green, blue));
}

const blockFormats = {
  DXT1: { bytes: 8, format: 33776 },
  DXT3: { bytes: 16, format: 33778 },
  DXT5: { bytes: 16, format: 33779 },
};

function channel(mask) {
  if (!mask) return () => 255;
  const shift = 31 - Math.clz32(mask & -mask);
  const max = mask >>> shift;
  return (pixel) => Math.round(((pixel & mask) >>> shift) * 255 / max);
}

// EQG archives mix compressed blocks with packed RGB and ARGB images. Read
// the declared channel masks, including 565/1555, and skip row padding.
function unpackPixels(source, width, height, stride, bytes, masks) {
  const rgba = new Uint8Array(width * height * 4);
  let dst = 0;
  // Fast path for standard 32-bit BGRA / BGRX and RGBA / RGBX layouts.
  if (bytes === 4 && masks[1] === 0x0000ff00 && (masks[3] === 0xff000000 || masks[3] === 0)) {
    const opaque = masks[3] === 0;
    if (masks[0] === 0x00ff0000 && masks[2] === 0x000000ff) {
      for (let y = 0; y < height; y++) {
        let src = y * stride;
        for (let x = 0; x < width; x++, src += 4) {
          rgba[dst++] = source[src + 2];
          rgba[dst++] = source[src + 1];
          rgba[dst++] = source[src];
          rgba[dst++] = opaque ? 255 : source[src + 3];
        }
      }
      return rgba;
    }
    if (masks[0] === 0x000000ff && masks[2] === 0x00ff0000) {
      for (let y = 0; y < height; y++) {
        let src = y * stride;
        for (let x = 0; x < width; x++, src += 4) {
          rgba[dst++] = source[src];
          rgba[dst++] = source[src + 1];
          rgba[dst++] = source[src + 2];
          rgba[dst++] = opaque ? 255 : source[src + 3];
        }
      }
      return rgba;
    }
  }
  const [red, green, blue, alpha] = masks.map(channel);
  for (let y = 0; y < height; y++) {
    let src = y * stride;
    for (let x = 0; x < width; x++, src += bytes) {
      let pixel = source[src] | (source[src + 1] << 8);
      if (bytes >= 3) pixel |= source[src + 2] << 16;
      if (bytes === 4) pixel |= source[src + 3] << 24;
      rgba[dst++] = red(pixel);
      rgba[dst++] = green(pixel);
      rgba[dst++] = blue(pixel);
      rgba[dst++] = alpha(pixel);
    }
  }
  return rgba;
}

// Sage consumes the top mip of the first face. Never let lower mip levels
// or bytes outside a file's view substitute for missing image data.
export function convertDDS2Jimp(buf, name) {
  const data = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const word = (offset) => data.getUint32(offset, true);
  if (data.byteLength < DDS_HEADER_BYTES || word(0) !== 0x20534444 ||
      word(4) !== 124 || word(76) !== 32) {
    throw new Error(`Invalid DDS header: ${name}`);
  }

  const width = word(16);
  const height = word(12);
  const flags = word(80);
  const isCubemap = Boolean(word(112) & DDSCAPS2_CUBEMAP);
  if (!width || !height || (isCubemap && (word(112) & DDSCAPS2_ALL_FACES) !== DDSCAPS2_ALL_FACES)) {
    throw new Error(`Invalid DDS dimensions or faces: ${name}`);
  }

  const source = buf.subarray(DDS_HEADER_BYTES);
  let format;
  let pixels;
  let mip;
  if (flags & DDPF_FOURCC) {
    const code = String.fromCharCode(...buf.subarray(84, 88));
    const block = blockFormats[code];
    if (!block) throw new Error(`Unsupported DDS compression ${code}: ${name}`);
    const length = Math.ceil(width / 4) * Math.ceil(height / 4) * block.bytes;
    if (source.length < length) throw new Error(`Truncated DDS blocks: ${name}`);
    format = block.format;
    mip = source.subarray(0, length);
    // dxt-js returns a view into reusable decoder memory.
    pixels = dxt.decompress(mip, width, height, dxt.flags[code]).slice();
  } else {
    const bits = word(88);
    const masks = [word(92), word(96), word(100), word(104)];
    if (!(flags & DDPF_RGB) || ![16, 24, 32].includes(bits) || !masks.slice(0, 3).every(Boolean)) {
      throw new Error(`Unsupported DDS pixel layout: ${name}`);
    }
    const rowBytes = width * bits / 8;
    let stride = word(8) & DDSD_PITCH ? word(20) : rowBytes;
    // Some classic DDS files set DDSD_PITCH but store the entire top mip's
    // byte count. Only reinterpret it if that pitch cannot fit the rows.
    if (stride === rowBytes * height && source.length < (height - 1) * stride + rowBytes) {
      stride = rowBytes;
    }
    if (stride < rowBytes || source.length < (height - 1) * stride + rowBytes) {
      throw new Error(`Truncated DDS pixels: ${name}`);
    }
    format = bits === 16 && masks[3] ? 15 : bits;
    pixels = unpackPixels(source, width, height, stride, bits / 8, masks);
    mip = pixels;
  }
  return [pixels, {
    width, height, format, isCubemap, mipmapCount: 1,
    mipmaps: [{ data: mip, width, height }],
  }];
}
