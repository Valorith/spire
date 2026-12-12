// Generated PATCH handlers diff a complete row. Overlay only the fields the
// user actually touched, preserving intervening edits to all other columns.
export class RecordConflict extends Error {
  constructor(current) {
    super('Record changed on the server');
    this.current = current;
  }
}

export function mergeRecord(saved, latest, changes, identity = ['id', 'zone', 'version']) {
  if (!latest || identity.some((key) => saved[key] !== latest[key])) {
    throw new RecordConflict(null);
  }
  if (Object.keys(changes).some((key) => saved[key] !== latest[key] && latest[key] !== changes[key])) {
    throw new RecordConflict(latest);
  }
  return { ...latest, ...changes };
}

export function requireUnchanged(saved, latest) {
  if (!latest || Object.keys(saved).some((key) => latest[key] !== saved[key])) {
    throw new RecordConflict(null);
  }
}
