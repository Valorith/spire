// Shared by text fields and the visual catalogue. SpireQueryBuilder takes a
// one-based page number and encodes it as the API's zero-based offset.
export async function queryEntities(Spire, kind, text, limit, page = 1, signal) {
  const builder = new Spire.SpireQueryBuilder();
  const query = text.trim();
  if (/^\d+$/.test(query)) {
    builder.where('id', '=', query);
  } else if (query) {
    const term = query.replace(/\\/g, '\\\\').replace(/\./g, '\\.');
    builder.where('name', 'like', term);
    if (kind === 'NPC') {
      const stored = term.replace(/\s+/g, '_');
      if (stored !== term) builder.whereOr('name', 'like', stored);
      builder.whereOr('lastname', 'like', term);
    }
  }
  const params = builder.orderBy(['name', 'id']).limit(limit).page(page).get();
  const { ItemApi, NpcTypeApi, SpellsNewApi } = Spire.SpireApiTypes;
  const config = Spire.SpireApi.cfg();
  const options = { signal };
  const { data } = await (kind === 'Item' ? new ItemApi(...config).listItems(params, options)
    : kind === 'Spell' ? new SpellsNewApi(...config).listSpellsNews(params, options)
      : new NpcTypeApi(...config).listNpcTypes(params, options));
  return data ?? [];
}
