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

// The server locks the row and checks the original values in the same
// transaction as the write. Guard related values used for validation too.
export async function patchRecord(Spire, resource, id, current, changes, guard = []) {
  const keys = Object.keys(changes);
  if (!keys.length) {
    return current;
  }
  const expected = Object.fromEntries([...new Set([...keys, ...guard])]
    .filter((key) => Object.hasOwn(current, key) || Object.hasOwn(changes, key))
    .map((key) => [key, current[key] ?? null]));
  const data = await editResult(Spire.SpireApi.v1().patch(`sage-edit/${resource}/${id}`, { expected, changes }));
  if ((resource === 'grid_entry' ? data?.gridid : data?.id) !== id) {
    throw new Error('Unexpected edit response');
  }
  return data;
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
}
