import { PFSArchive } from '../../../../sage/lib/pfs/pfs.js';

const MB = 1024 * 1024;

// Index the archive once. Inflate terrain and selected structural models
// on demand, never textures, animation libraries or sounds.
class TerrainArchive extends PFSArchive {
  remaining = 64 * MB;

  getFile(name) {
    const size = this.filesUncompressedSize.get(name.toLowerCase());
    if (!size || size > this.remaining) {
      return null;
    }
    this.remaining -= size;
    return super.getFile(name);
  }
}

export function openTerrainArchive(bytes) {
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength < 16 || bytes.byteLength > 48 * MB) {
    return null;
  }
  // Limit the directory and its compressed expansion before handing it to
  // the common reader. It eagerly inflates the table of member names.
  const view = new DataView(bytes);
  const offset = view.getUint32(0, true);
  if (offset < 12 || offset + 4 > bytes.byteLength) {
    return null;
  }
  const count = view.getUint32(offset, true);
  if (!count || count > 16384 || offset + 4 + count * 12 > bytes.byteLength) {
    return null;
  }
  let total = 0;
  for (let i = 0; i < count; i++) {
    const index = offset + 4 + i * 12;
    const type = view.getUint32(index, true);
    const size = view.getUint32(index + 8, true);
    if ((type === 0x61580ac9 || type === 0xffffffff) && size > MB) {
      return null;
    }
    total += size;
    if (total > 256 * MB) {
      return null;
    }
  }
  const archive = new TerrainArchive();
  return archive.openFromFile(bytes) ? archive : null;
}

// An external ZON can disambiguate terrain files or place modular floors.
export async function sourceGeometry({ bytes, format, name, structures }, readZon) {
  const archive = openTerrainArchive(bytes);
  if (!archive) {
    return null;
  }
  if (format === 's3d') {
    const { readS3dGeometry } = await import('./terrain-s3d.js');
    return readS3dGeometry(archive, name);
  }
  if (format !== 'eqg') {
    return null;
  }
  const { readEqgGeometry } = await import('./terrain-eqg.js');
  let header = null;
  if (!archive.getFilenames('.zon').length && (structures || archive.getFilenames('.ter').length !== 1)) {
    header = await readZon();
  }
  return readEqgGeometry(archive, name, header, structures);
}
