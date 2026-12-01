const compatibilityField = { name: 'compatibility', type: 'string[]', optional: true, facet: true };

const metadataFields = ['ecosystem', 'maintainers'].map(name => (
  { name, type: 'string[]', optional: true, facet: true }
));

const fields = [
  { name: 'title', type: 'string' },
  { name: 'project_machine_name', type: 'string' },
  { name: 'description', type: 'string' },
  { name: 'composer_package', type: 'string', optional: true },
  { name: 'url', type: 'string', index: false },
  { name: 'type', type: 'string', facet: true },
  { name: 'category', type: 'string[]', facet: true },
  { name: 'author', type: 'string', optional: true, facet: true },
  { name: 'development_status', type: 'string', facet: true, optional: true },
  { name: 'maintenance_status', type: 'string', facet: true, optional: true },
  { name: 'security_coverage', type: 'string', facet: true, optional: true },
  { name: 'has_releases', type: 'bool', facet: true },
  { name: 'active_installs', type: 'int64' },
  { name: 'changed', type: 'int64' },
  { name: 'core_semver_minimum', type: 'int32', optional: true },
  { name: 'core_semver_maximum', type: 'int32', optional: true },
];

export function createSearchIndex(request, host, apiKey, collection) {
  const collectionPath = '/collections/' + encodeURIComponent(collection);
  function send(path, options = {}, allowedStatuses) {
    return request(new URL(path, host), {
      ...options,
      headers: { 'x-typesense-api-key': apiKey, ...options.headers },
      redirect: 'error',
    }, allowedStatuses);
  }

  return {
    async ensureExists(beforeCreate, withCompatibility = false, withMetadata = false) {
      const additions = [
        ...(withCompatibility ? [compatibilityField] : []),
        ...(withMetadata ? metadataFields : []),
      ];
      const existing = await send(collectionPath, {}, [404]);
      if (existing.status !== 404) {
        const schema = await existing.json();
        const author = schema.fields?.find(field => field.name === 'author');
        const changes = author && !author.facet
          ? [{ name: 'author', drop: true }, fields.find(field => field.name === 'author')]
          : [];
        changes.push(...additions.filter(added => !schema.fields?.some(field => field.name === added.name)));
        if (changes.length) {
          const updated = await send(collectionPath, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              fields: changes,
            }),
          });
          await updated.body?.cancel();
        }
        return;
      }

      await existing.body?.cancel();
      beforeCreate();
      const created = await send('/collections', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: collection, fields: [...fields, ...additions], default_sorting_field: 'active_installs' }),
      }, [409]);
      await created.body?.cancel();
    },

    async publish(rows) {
      const upserts = rows.filter(row => row.document !== null);
      if (upserts.length) {
        const response = await send(collectionPath + '/documents/import?action=upsert', {
          method: 'POST',
          headers: { 'content-type': 'text/plain' },
          body: upserts.map(row => row.document).join('\n'),
        });
        const results = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
        if (results.length !== upserts.length) throw new Error('Typesense returned an incomplete import response');

        const failed = results.flatMap((result, index) => result.success === true
          ? []
          : [upserts[index].nid + ': ' + (result.error ?? 'unknown error').slice(0, 240)]);
        if (failed.length) {
          throw new Error('Typesense rejected ' + failed.length + ' documents: ' + failed.slice(0, 3).join(', '));
        }
      }

      for (const row of rows) {
        if (row.document !== null) continue;
        const response = await send(collectionPath + '/documents/' + row.nid, { method: 'DELETE' }, [404]);
        await response.body?.cancel();
      }
    },
  };
}
