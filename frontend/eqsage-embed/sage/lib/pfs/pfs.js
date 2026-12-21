import { deflate } from 'pako';
import { unzlibSync } from 'fflate';
import { Buffer } from 'buffer';

const polynomial = 0x04C11DB7;
const MAX_BLOCK_SIZE = 8192; // the client will crash if you make this bigger, so don't.

function readUInt32LE(buffer, offset) {
  return (buffer[offset] |
         (buffer[offset + 1] << 8) |
         (buffer[offset + 2] << 16) |
         (buffer[offset + 3] << 24)) >>> 0;
}

function readInt32LE(buffer, offset) {
  return readUInt32LE(buffer, offset) | 0;
}

// Validate the block chain before storing it or allocating the decoded file.
// An out-of-range typed-array read otherwise looks like a zero-length block
// and the scan can run forever without reaching the declared size.
function readBlocks(payload, offset, size) {
  if (offset < 12 || offset > payload.length) return null;
  const start = offset;
  while (size > 0) {
    if (offset + 8 > payload.length) return null;
    const compressed = readUInt32LE(payload, offset);
    const decoded = readUInt32LE(payload, offset + 4);
    offset += 8 + compressed;
    if (!compressed || offset > payload.length || !decoded || decoded > size || decoded > MAX_BLOCK_SIZE) {
      return null;
    }
    size -= decoded;
  }
  return payload.subarray(start, offset);
}

function inflateBlocks(blocks, size) {
  const output = new Uint8Array(size);
  let written = 0;
  for (let offset = 0; offset < blocks.length;) {
    const compressed = readUInt32LE(blocks, offset);
    const decoded = readUInt32LE(blocks, offset + 4);
    const end = offset + 8 + compressed;
    const target = output.subarray(written, written + decoded);
    const bytes = unzlibSync(blocks.subarray(offset + 8, end), { out: target });
    if (bytes?.length !== decoded) throw new Error('Incomplete PFS block');
    if (bytes !== target) output.set(bytes, written);
    written += decoded;
    offset = end;
  }
  return output;
}

function writeUInt32LE(buffer, value, offset) {
  buffer[offset] = value & 0xFF;
  buffer[offset + 1] = (value >> 8) & 0xFF;
  buffer[offset + 2] = (value >> 16) & 0xFF;
  buffer[offset + 3] = (value >> 24) & 0xFF;
}

function writeInt32LE(buffer, value, offset) {
  writeUInt32LE(buffer, value < 0 ? value + 0x100000000 : value, offset);
}

function concatTypedArrays(a, b) {
  const c = new Uint8Array(a.length + b.length);
  c.set(a, 0);
  c.set(b, a.length);
  return c;
}

export class PFSCRC {
  constructor() {
    this.crcTable = new Int32Array(256);
    this.generateCRCTable();
  }

  generateCRCTable() {
    for (let i = 0; i < 256; ++i) {
      let crcAccum = i << 24;
      for (let j = 0; j < 8; ++j) {
        if ((crcAccum & 0x80000000) !== 0) {
          crcAccum = (crcAccum << 1) ^ polynomial;
        } else {
          crcAccum = crcAccum << 1;
        }
      }
      this.crcTable[i] = crcAccum;
    }
  }

  update(crc, data) {
    for (let i = 0; i < data.length; ++i) {
      const index = ((crc >> 24) ^ data[i]) & 0xFF;
      crc = (crc << 8) ^ this.crcTable[index];
    }
    return crc;
  }

  get(s) {
    const len = s.length;
    if (len === 0) {
      return 0;
    }

    let crc = 0;
    const table = this.crcTable;
    for (let i = 0; i < len; ++i) {
      crc = (crc << 8) ^ table[((crc >> 24) ^ (s.charCodeAt(i) & 0xFF)) & 0xFF];
    }
    // Match the NUL terminator included by Buffer.alloc(s.length + 1).
    crc = (crc << 8) ^ table[(crc >> 24) & 0xFF];
    return crc;
  }
}

const crcInstance = new PFSCRC();
export class PFSArchive {
  constructor() {
    this.files = new Map();
    this.filesUncompressedSize = new Map();
    this.footer = false;
    this.footerDate = 0;
  }

  open() {
    this.close();
    return true;
  }

  openWithDate(date) {
    this.close();
    this.footer = true;
    this.footerDate = date;
    return true;
  }

  openFromFile(arrayBuffer) {
    this.close();
    const buffer = new Uint8Array(arrayBuffer);
    if (buffer.length < 12 || String.fromCharCode(...buffer.subarray(4, 8)) !== 'PFS ') return false;

    const dirOffset = readUInt32LE(buffer, 0);
    if (dirOffset < 12 || dirOffset + 4 > buffer.length) return false;
    const dirCount = readUInt32LE(buffer, dirOffset);
    const footerOffset = dirOffset + 4 + dirCount * 12;
    if (footerOffset > buffer.length) return false;

    const payload = buffer.subarray(0, dirOffset);
    const entries = [];
    let filenames = null;
    for (let pos = dirOffset + 4; pos < footerOffset; pos += 12) {
      const crc = readInt32LE(buffer, pos);
      const offset = readUInt32LE(buffer, pos + 4);
      const size = readUInt32LE(buffer, pos + 8);
      const blocks = readBlocks(payload, offset, size);
      if (!blocks) return false;

      // Some clients use 0xffffffff for global_chr and global4_chr.
      if (crc !== 0x61580ac9 && crc !== -1) {
        entries.push({ crc, size, blocks });
        continue;
      }
      if (filenames || size < 4) return false;
      try {
        filenames = inflateBlocks(blocks, size);
      } catch {
        return false;
      }
    }
    if (!filenames) return false;

    const count = readUInt32LE(filenames, 0);
    const names = new Map();
    let pos = 4;
    for (let i = 0; i < count; i++) {
      if (pos + 4 > filenames.length) return false;
      const length = readUInt32LE(filenames, pos);
      pos += 4;
      const end = pos + length;
      if (!length || end > filenames.length || filenames[end - 1] !== 0) return false;
      const filename = Buffer.from(filenames.buffer, pos, length - 1).toString('latin1').toLowerCase();
      const crc = crcInstance.get(filename);
      if (!names.has(crc)) names.set(crc, filename);
      pos = end;
    }

    // Publish only a complete directory. Failed reads must leave no stale
    // or partially indexed files for a subsequent conversion.
    for (const { crc, blocks, size } of entries) {
      const filename = names.get(crc);
      if (!filename) continue;
      this.files.set(filename, blocks);
      this.filesUncompressedSize.set(filename, size);
    }
    if (footerOffset + 9 <= buffer.length) {
      this.footerDate = readUInt32LE(buffer, footerOffset + 5);
      this.footer = true;
    }
    return true;
  }

  saveToFile() {
    // We'll store all parts of the final file in this array.
    const parts = [];
    let currentLength = 0;
  
    // 1. Write header placeholder (12 bytes: 4 bytes for dirOffset placeholder, then 'PFS ', and some data)
    const header = new Uint8Array(12);
    parts.push(header);
    currentLength += 12;
  
    const preamble = new Uint8Array([0x50, 0x46, 0x53, 0x20, 0, 0, 2, 0]); // 'PFS ' and additional data
    header.set(preamble, 4);
  
    // 2. Prepare filesList. Instead of multiple concat calls, we will do it in one shot.
    let fileCount = 0;
    for (const [_fileName] of this.files) {
      fileCount++;
    }
  
    // Calculate total size needed for filesList
    // filesList structure:
    // [fileCount:4 bytes] [for each file: filenameLen(4 bytes) + filename(ASCII including NULL)]
    let filesListSize = 4; // for fileCount
    for (const [filename] of this.files) {
      const filenameLen = filename.length + 1; // +1 for null terminator
      filesListSize += 4 + filenameLen;
    }
  
    const filesList = new Uint8Array(filesListSize);
    let filePos = 0;
    writeUInt32LE(filesList, fileCount, filePos);
    filePos += 4;
  
    const dirEntries = [];
  
    // 3. Append each file's compressed data, track directory entries, and build filesList in one go
    for (const [filename, data] of this.files) {
      const crc = crcInstance.get(filename);
      const offset = currentLength;
      const sz = this.filesUncompressedSize.get(filename);
  
      // Append file data
      parts.push(data);
      currentLength += data.length;
  
      dirEntries.push({ crc, offset, sz });
  
      // Add filename to filesList
      const filenameLen = filename.length + 1;
      writeUInt32LE(filesList, filenameLen, filePos);
      filePos += 4;
      for (let i = 0; i < filename.length; ++i) {
        filesList[filePos++] = filename.charCodeAt(i);
      }
      filesList[filePos++] = 0; // Null terminator
    }
  
    // 4. Deflate the filesList and append
    const deflatedFileList = this.writeDeflatedFileBlock(filesList);
    if (!deflatedFileList) {
      return false;
    }
  
    const fileOffset = currentLength; // Where the filesList block is stored
    parts.push(deflatedFileList);
    currentLength += deflatedFileList.length;
  
    const fileSize = filesList.length;
  
    // 5. Write directory offset at the start
    const dirOffset = currentLength;
    writeUInt32LE(parts[0], dirOffset, 0); // parts[0] = header
  
    // 6. Directory count
    const dirCount = dirEntries.length + 1; // +1 for the filenames entry
    const dirCountBuffer = new Uint8Array(4);
    writeUInt32LE(dirCountBuffer, dirCount, 0);
    parts.push(dirCountBuffer);
    currentLength += 4;
  
    // 7. Append directory entries
    for (const { crc, offset, sz } of dirEntries) {
      const entryBuffer = new Uint8Array(12);
      writeInt32LE(entryBuffer, crc, 0);
      writeUInt32LE(entryBuffer, offset, 4);
      writeUInt32LE(entryBuffer, sz, 8);
      parts.push(entryBuffer);
      currentLength += 12;
    }
  
    // 8. Append the special directory entry for the filenames block
    const dirEntryBuffer = new Uint8Array(12);
    writeInt32LE(dirEntryBuffer, 0x61580AC9, 0);
    writeUInt32LE(dirEntryBuffer, fileOffset, 4);
    writeUInt32LE(dirEntryBuffer, fileSize, 8);
    parts.push(dirEntryBuffer);
    currentLength += 12;
  
    // 9. Append footer if any
    if (this.footer) {
      const footerBuffer = new Uint8Array(9);
      footerBuffer.set(new TextEncoder().encode('STEVE'), 0);
      writeUInt32LE(footerBuffer, this.footerDate, 5);
      parts.push(footerBuffer);
      currentLength += 9;
    }
  
    // 10. Concatenate everything into a single Uint8Array
    const finalBuffer = new Uint8Array(currentLength);
    {
      let offset = 0;
      for (const part of parts) {
        finalBuffer.set(part, offset);
        offset += part.length;
      }
    }
  
    return finalBuffer;
  }
  
  concatTypedArrays(a, b) {
    const c = new Uint8Array(a.length + b.length);
    c.set(a, 0);
    c.set(b, a.length);
    return c;
  }

  close() {
    this.footer = false;
    this.footerDate = 0;
    this.files.clear();
    this.filesUncompressedSize.clear();
  }

  getFile(filename) {
    const filenameLower = filename.toLowerCase();
    const data = this.files.get(filenameLower);

    if (data) {
      const uncompressedSize = this.filesUncompressedSize.get(filenameLower);
      return inflateBlocks(data, uncompressedSize);
    }

    return null;
  }

  setFile(filename, data) {
    const filenameLower = filename.toLowerCase();

    const deflatedData = this.writeDeflatedFileBlock(data);
    this.files.set(filenameLower, deflatedData);
    this.filesUncompressedSize.set(filenameLower, data.length);

    return true;
  }

  deleteFile(filename) {
    const filenameLower = filename.toLowerCase();
    this.files.delete(filenameLower);
    this.filesUncompressedSize.delete(filenameLower);
    return true;
  }

  renameFile(filename, newFilename) {
    const filenameLower = filename.toLowerCase();
    const newFilenameLower = newFilename.toLowerCase();

    if (this.files.has(newFilenameLower)) {
      return false;
    }

    const data = this.files.get(filenameLower);
    if (data) {
      this.files.set(newFilenameLower, data);
      this.files.delete(filenameLower);

      const uncompressedSize = this.filesUncompressedSize.get(filenameLower);
      this.filesUncompressedSize.set(newFilenameLower, uncompressedSize);
      this.filesUncompressedSize.delete(filenameLower);
      return true;
    }

    return false;
  }

  fileExists(filename) {
    const filenameLower = filename.toLowerCase();
    return this.files.has(filenameLower);
  }

  getFilenames(ext) {
    const extLower = ext.toLowerCase();
    const outFiles = [];

    for (const filename of this.files.keys()) {
      if (extLower === '*' || filename.endsWith(extLower)) {
        outFiles.push(filename);
      }
    }

    return outFiles;
  }

  writeDeflatedFileBlock(fileBuffer) {
    const chunks = [];
    let totalBytes = 0;
    let pos = 0;
    let remain = fileBuffer.length;

    while (remain > 0) {
      const sz = remain >= MAX_BLOCK_SIZE ? MAX_BLOCK_SIZE : remain;
      remain -= sz;

      const block = deflate(fileBuffer.subarray(pos, pos + sz));
      pos += sz;

      const entryBuffer = new Uint8Array(8 + block.length);
      writeUInt32LE(entryBuffer, block.length, 0);
      writeUInt32LE(entryBuffer, sz, 4);
      entryBuffer.set(block, 8);
      chunks.push(entryBuffer);
      totalBytes += entryBuffer.length;
    }

    const outBuffer = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      outBuffer.set(chunk, offset);
      offset += chunk.length;
    }
    return outBuffer;
  }
}
