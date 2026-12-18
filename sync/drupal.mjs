const commonRelationships = {
  field_maintenance_status: 'maintenance_status',
  field_development_status: 'development_status',
  uid: 'author',
};
const fields = [
  'drupal_internal__nid', 'title', 'body', 'changed', 'field_project_machine_name',
  'field_composer_namespace', 'field_active_installs_total', 'field_project_has_releases',
  'field_core_semver_minimum', 'field_core_semver_maximum', 'field_security_advisory_coverage',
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

function projectDocument(project, included, type, relationships) {
  const a = project.attributes;
  const nid = a?.drupal_internal__nid;
  const changed = Date.parse(a?.changed);
  if (project.type !== 'node--' + type || !Number.isSafeInteger(nid) || nid <= 0
      || typeof a.title !== 'string' || !a.title || typeof a.field_project_machine_name !== 'string'
      || !a.field_project_machine_name || !Number.isFinite(changed)) {
    throw new Error('Drupal project ' + (nid ?? project.id ?? '(unknown)') + ' has missing or invalid required fields');
  }

  const doc = {
    id: String(nid),
    type,
    title: a.title,
    project_machine_name: a.field_project_machine_name,
    url: a.field_project_machine_name === String(nid)
      ? 'https://www.drupal.org/node/' + nid
      : 'https://www.drupal.org/project/' + encodeURIComponent(a.field_project_machine_name),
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

  doc.category ??= [];
  return doc;
}

export async function fetchProjects(request, source, pageSize, scan) {
  const { endpoint, type } = source;
  const relationships = type === 'project_module'
    ? { field_module_categories: 'category', ...commonRelationships }
    : commonRelationships;
  const relationshipFields = Object.keys(relationships);
  const url = new URL(endpoint);
  url.searchParams.set('filter[status]', '1');
  url.searchParams.set('sort', 'drupal_internal__nid');
  url.searchParams.set('page[limit]', String(pageSize));
  url.searchParams.set('include', relationshipFields.join(','));
  url.searchParams.set('fields[node--' + type + ']', [...fields, ...relationshipFields].join(','));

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
      const documents = payload.data.map(project => projectDocument(project, included, type, relationships));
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

function themeUrl(endpoint, params) {
  const url = new URL(endpoint);
  url.searchParams.set('type', 'project_theme');
  url.searchParams.set('status', '1');
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  return url;
}

async function legacyList(request, url) {
  const response = await request(url, { headers: { accept: 'application/json' } });
  const payload = await response.json();
  if (!Array.isArray(payload.list) || typeof payload.self !== 'string') {
    throw new Error('Drupal returned an invalid REST listing');
  }
  return payload;
}

export function createThemeSource(request, endpoint) {
  let terms;
  return {
    async fetch(pageSize, scan) {
      const url = themeUrl(endpoint, {
        limit: pageSize,
        page: scan.cursor,
        sort: scan.full ? 'nid' : 'changed',
        direction: scan.full ? 'ASC' : 'DESC',
      });
      const { list, next } = await legacyList(request, url);
      if (next != null) {
        const nextUrl = new URL(next, url);
        // Drupal may advertise legacy pages on classic.drupal.org. We only
        // use the page number and reconstruct requests against our configured endpoint.
        if (Number(nextUrl.searchParams.get('page')) !== scan.cursor + 1) {
          throw new Error('Drupal returned an invalid next theme page');
        }
      }

      let previous = scan.full ? 0 : Infinity;
      for (const node of list) {
        const value = Number(scan.full ? node.nid : node.changed);
        if (!Number.isSafeInteger(value) || value <= 0 || (scan.full ? value <= previous : value > previous)) {
          throw new Error('Drupal returned themes out of the requested sort order');
        }
        previous = value;
      }
      const relevant = scan.full ? list : list.filter(node => Number(node.changed) >= scan.since);
      if (!terms && relevant.some(node => node.taxonomy_vocabulary_44 || node.taxonomy_vocabulary_46)) {
        const termsUrl = new URL('taxonomy_term.json', endpoint);
        termsUrl.searchParams.append('vocabulary[]', '44');
        termsUrl.searchParams.append('vocabulary[]', '46');
        termsUrl.searchParams.set('limit', '50');
        const payload = await legacyList(request, termsUrl);
        if (payload.next) throw new Error('Drupal returned an incomplete theme status vocabulary');
        terms = new Map(payload.list.map(({ tid, name }) => [String(tid), name]));
      }

      const documents = relevant.map(node => {
        const changed = Number(node.changed);
        if (!Number.isSafeInteger(changed) || changed <= 0) throw new Error('Invalid change time for theme ' + node.nid);
        const doc = projectDocument({
          type: 'node--' + node.type,
          id: node.nid,
          attributes: {
            ...node,
            drupal_internal__nid: Number(node.nid),
            changed: new Date(changed * 1000).toISOString(),
          },
        }, new Map(), 'project_theme', {});
        if (node.author?.name) doc.author = node.author.name;
        const maintenance = terms?.get(String(node.taxonomy_vocabulary_44?.id));
        const development = terms?.get(String(node.taxonomy_vocabulary_46?.id));
        if (maintenance) doc.maintenance_status = maintenance;
        if (development) doc.development_status = development;
        return doc;
      });
      return { documents, cursor: scan.cursor + 1, done: !next || relevant.length < list.length };
    },

    async existingIds(ids) {
      const url = themeUrl(endpoint, { limit: ids.length });
      for (const id of ids) url.searchParams.append('nid[]', String(id));
      const { list, next } = await legacyList(request, url);
      const returned = new Set(list.map(node => Number(node.nid)));
      if (returned.size !== list.length || (next && returned.size !== ids.length) ||
          list.some(node => node.type !== 'project_theme' || !ids.includes(Number(node.nid)))) {
        throw new Error('Drupal returned an invalid theme reconciliation result');
      }
      return list.map(node => Number(node.nid));
    },
  };
}
