import { currentJournal } from './scene/workspace/journal.js';

export class RecordConflict extends Error {
  constructor(current, message = 'Record changed on the server') {
    super(message);
    this.current = current;
  }
}

async function editResult(request) {
  try {
    return (await request).data;
  } catch (error) {
    if (error.response?.status === 409) {
      throw new RecordConflict(null, error.response.data?.error);
    }
    throw error;
  }
}

export const postEdit = (Spire, resource, body) =>
  editResult(Spire.SpireApi.v1().post(`sage-edit/${resource}`, body));

// A conflict has already been normalized by editResult. A timeout, server
// error or lost response cannot tell us whether the transaction committed.
export function editRejectionMessage(error, fallback) {
  if (error instanceof RecordConflict) {
    return error.message || fallback;
  }
  const { status, data } = error.response ?? {};
  if (status >= 400 && status < 500 && status !== 408) {
    return (typeof data?.error === 'string' && data.error.trim()) || fallback;
  }
  return null;
}

// The server locks the row and checks the original values in the same
// transaction as the write. Guard related values used for validation too.
export async function patchRecord(Spire, resource, id, current, changes, guard = [], path) {
  const keys = Object.keys(changes);
  if (!keys.length) {
    return current;
  }
  const expected = Object.fromEntries([...new Set([...keys, ...guard])]
    .filter((key) => Object.hasOwn(current, key) || Object.hasOwn(changes, key))
    .map((key) => [key, current[key] ?? null]));
  const body = { expected, changes };
  if (resource === 'grid_entry') {
    body.expected_path = path.points;
    body.revision = path.revision;
  }
  const journal = currentJournal(Spire);
  const data = await editResult(Spire.SpireApi.v1().patch(`sage-edit/${resource}/${id}`, body));
  const matched = resource === 'grid_entry'
    ? data?.gridid === id && data.zoneid === current.zoneid && data.number === current.number
    : data?.id === id && (resource !== 'grid' || data.zoneid === current.zoneid);
  if (!matched) {
    throw new Error('Unexpected edit response');
  }
  journal?.record([{ resource, id, expected, changes }], [data]);
  return data;
}

// A single row uses the same endpoint as the detailed editor. Never split a
// group across separate HTTP writes, even on a server without layout support.
export async function writeLayout(Spire, rows, { replay = false, label } = {}) {
  const journal = currentJournal(Spire);
  const [{ resource, id, expected, changes }] = rows;
  const result = rows.length === 1
    ? [await editResult(Spire.SpireApi.v1().patch(`sage-edit/${resource}/${id}`, { expected, changes }))]
    : await postEdit(Spire, 'scene_layout', { rows });
  if (!Array.isArray(result) || rows.length !== result.length || rows.some((row, i) => result[i]?.id !== row.id)) {
    throw new Error('Unexpected layout response');
  }
  if (!replay) journal?.record(rows, result, label);
  return result;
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

export async function deleteRecord(Spire, resource, expected) {
  const { id } = expected;
  const data = await editResult(Spire.SpireApi.v1().delete(`sage-edit/${resource}/${id}`, { data: { expected } }));
  if (data?.id !== id) {
    throw new Error('Unexpected delete response');
  }
  return data;
}
