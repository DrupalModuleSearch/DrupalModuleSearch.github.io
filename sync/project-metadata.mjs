const nodesEndpoint = 'https://www.drupal.org/api-d7/node.json';

async function fetchNodes(request, ids) {
  if (!ids.length) return [];
  const url = new URL(nodesEndpoint);
  url.searchParams.set('status', '1');
  url.searchParams.set('limit', String(ids.length));
  for (const id of ids) url.searchParams.append('nid[]', String(id));
  const response = await request(url, { headers: { accept: 'application/json' } });
  const payload = await response.json();
  if (!Array.isArray(payload.list)) throw new Error('Drupal returned an invalid project metadata batch');
  const returned = new Set(payload.list.map(node => Number(node.nid)));
  // RESTWS can emit a next link for a full page even when it contains every requested ID.
  if (returned.size !== payload.list.length || (payload.next && returned.size !== ids.length) ||
      [...returned].some(id => !ids.includes(id))) {
    throw new Error('Drupal returned an invalid project metadata batch');
  }
  return payload.list;
}

export async function fetchEcosystems(request, ids) {
  const nodes = await fetchNodes(request, ids);
  const references = new Map(nodes.map(node => [
    Number(node.nid),
    (node.field_project_ecosystem || []).map(ref => Number(ref.id)).filter(id => Number.isSafeInteger(id) && id > 0),
  ]));
  const unique = [...new Set([...references.values()].flat())];
  const names = new Map();
  for (let offset = 0; offset < unique.length; offset += 50) {
    for (const node of await fetchNodes(request, unique.slice(offset, offset + 50))) {
      if (typeof node.title === 'string' && node.title.trim()) names.set(Number(node.nid), node.title.trim());
    }
  }
  return new Map([...references].map(([id, refs]) => [
    id, [...new Set(refs.map(ref => names.get(ref)).filter(Boolean))].sort(),
  ]));
}

export async function fetchMaintainers(request, { nid, name }) {
  // Numeric machine names are sandboxes without a /project/ maintainer route.
  if (name === String(nid)) return [];
  const url = new URL('https://www.drupal.org/project/' + encodeURIComponent(name) + '/maintainers.json');
  const response = await request(url, { headers: { accept: 'application/json' } }, [404]);
  if (response.status === 404) {
    await response.body?.cancel();
    return [];
  }
  const payload = await response.json();
  if (!payload || typeof payload !== 'object' ||
      Object.values(payload).some(item => typeof item?.name !== 'string')) {
    throw new Error('Drupal returned an invalid maintainer list for ' + name);
  }
  return [...new Set(Object.values(payload).map(item => item.name.trim()).filter(Boolean))].sort();
}
