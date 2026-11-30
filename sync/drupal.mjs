const relationships = {
  field_module_categories: 'category',
  field_maintenance_status: 'maintenance_status',
  field_development_status: 'development_status',
  uid: 'author',
};
const fields = [
  'drupal_internal__nid', 'title', 'body', 'changed', 'field_project_machine_name',
  'field_composer_namespace', 'field_active_installs_total', 'field_project_has_releases',
  'field_core_semver_minimum', 'field_core_semver_maximum', 'field_security_advisory_coverage',
  ...Object.keys(relationships),
];

const entities = { amp: '&', apos: "'", gt: '>', lt: '<', nbsp: ' ', quot: '"' };

function plainText(html = '') {
  return html
    .replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x[\da-f]+|#\d+|amp|apos|gt|lt|nbsp|quot);/gi, (entity, key) => {
      if (!key.startsWith('#')) return entities[key.toLowerCase()];
      const hex = key[1].toLowerCase() === 'x';
      const code = parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : entity;
    })
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 6000)
    .toWellFormed();
}

function projectDocument(project, included) {
  const a = project.attributes;
  const nid = a?.drupal_internal__nid;
  const changed = Date.parse(a?.changed);
  if (project.type !== 'node--project_module' || !Number.isSafeInteger(nid) || nid <= 0
      || typeof a.title !== 'string' || !a.title || typeof a.field_project_machine_name !== 'string'
      || !a.field_project_machine_name || !Number.isFinite(changed)) {
    throw new Error('Drupal project ' + (nid ?? project.id ?? '(unknown)') + ' has missing or invalid required fields');
  }

  const doc = {
    id: String(nid),
    type: 'project_module',
    title: a.title,
    project_machine_name: a.field_project_machine_name,
    url: 'https://www.drupal.org/project/' + encodeURIComponent(a.field_project_machine_name),
    description: plainText(a.body?.value ?? a.body?.summary ?? ''),
    changed: Math.floor(changed / 1000),
    active_installs: a.field_active_installs_total ?? 0,
    has_releases: a.field_project_has_releases === true,
  };

  for (const [source, destination] of Object.entries({
    field_composer_namespace: 'composer_package',
    field_core_semver_minimum: 'core_semver_minimum',
    field_core_semver_maximum: 'core_semver_maximum',
    field_security_advisory_coverage: 'security_coverage',
  })) {
    if (a[source] != null && a[source] !== '') doc[destination] = a[source];
  }

  for (const [source, destination] of Object.entries(relationships)) {
    const value = project.relationships?.[source]?.data;
    const refs = Array.isArray(value) ? value : value ? [value] : [];
    const names = refs.map(({ type, id }) => included.get(type + '/' + id)?.attributes)
      .map(attributes => attributes?.display_name || attributes?.name)
      .filter(Boolean);
    if (destination === 'category') doc.category = [...new Set(names)].sort();
    else if (names.length) doc[destination] = names[0];
  }

  return doc;
}

export async function fetchProjects(request, endpoint, pageSize, scan) {
  const url = new URL(endpoint);
  url.searchParams.set('filter[status]', '1');
  url.searchParams.set('sort', 'drupal_internal__nid');
  url.searchParams.set('page[limit]', String(pageSize));
  url.searchParams.set('include', Object.keys(relationships).join(','));
  url.searchParams.set('fields[node--project_module]', fields.join(','));

  function filter(name, field, operator, value) {
    const prefix = 'filter[' + name + '][condition]';
    url.searchParams.set(prefix + '[path]', field);
    url.searchParams.set(prefix + '[operator]', operator);
    url.searchParams.set(prefix + '[value]', String(value));
  }

  filter('after-id', 'drupal_internal__nid', '>', scan.cursor);
  if (!scan.full) filter('updated', 'changed', '>=', scan.since);

  const visited = new Set();
  let page = url;
  while (true) {
    if (page.origin !== url.origin || page.pathname !== url.pathname || visited.has(page.href)) {
      throw new Error('Drupal returned an invalid pagination link');
    }
    visited.add(page.href);
    const response = await request(page, { headers: { accept: 'application/vnd.api+json' } });
    const payload = await response.json();
    if (!Array.isArray(payload.data) || !payload.links || typeof payload.links !== 'object') {
      throw new Error('Drupal returned an invalid project listing');
    }
    const next = payload.links.next?.href ?? payload.links.next;
    if (next != null && (typeof next !== 'string' || !next)) {
      throw new Error('Drupal returned an invalid pagination link');
    }
    if (payload.data.length > 0 || !next) {
      const included = new Map((payload.included ?? []).map(item => [item.type + '/' + item.id, item]));
      const documents = payload.data.map(project => projectDocument(project, included));
      let cursor = scan.cursor;
      for (const document of documents) {
        const id = Number(document.id);
        if (id <= cursor) throw new Error('Drupal returned projects out of cursor order');
        cursor = id;
      }
      return { documents, cursor, done: !next };
    }
    // Access checks can leave a JSON:API page empty even when a next page exists.
    page = new URL(next, page);
  }
}
