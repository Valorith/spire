const fs = require('node:fs');

// A compact snapshot stores the API field names once, followed by one JSON
// array per item. Only the search index stays expanded between requests.
function loadItemCatalog(file) {
  const lines = fs.readFileSync(file, 'utf8').trimEnd().split(/\r?\n/);
  const fields = JSON.parse(lines.shift());
  const positions = ['id', 'name', 'icon', 'idfile'].map(key => fields.indexOf(key));
  if (!lines.length || positions.includes(-1)) throw new Error('Invalid Sage item catalog');
  const byId = new Map();
  const items = lines.map(line => {
    const values = JSON.parse(line);
    const [id, name, icon, idfile] = positions.map(i => values[i]);
    if (values.length !== fields.length || !Number.isSafeInteger(id) || byId.has(id)) {
      throw new Error('Invalid or duplicate Sage item ' + id);
    }
    byId.set(id, line);
    return { id, name, icon, idfile };
  });
  const detail = item => {
    const values = JSON.parse(byId.get(item.id));
    return Object.fromEntries(fields.map((field, i) => [field, values[i]]));
  };
  return { items, itemDetail: detail };
}

module.exports = { loadItemCatalog };
