// The desktop adapter's getDirectoryHandle() creates missing folders even
// for read-only requests. Use its cached listing so browsing never writes.
export async function existingDirectory(parent, name, active) {
  if (typeof parent.path === 'string' && parent.values) {
    let count = 0;
    for await (const child of parent.values()) {
      if (!active() || ++count > 65536) {
        return null;
      }
      if (child.kind === 'directory' && child.name.toLowerCase() === name) {
        return child;
      }
    }
    return null;
  }
  return parent.getDirectoryHandle(name, { create: false });
}
