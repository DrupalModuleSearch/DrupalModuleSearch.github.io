export const facetMap = {
  category: { title: 'Categories' },
  maintenance_status: { title: 'Maintenance status' },
  development_status: { title: 'Development status' },
  security_coverage: {
    title: 'Security advisory coverage',
    labels: { covered: 'Covered', 'not-covered': 'Not covered', revoked: 'Coverage revoked' },
  },
  author: { title: 'Authors' },
  type: { title: 'Project type', labels: { project_module: 'Module', project_theme: 'Theme' } },
};

// Preserve positional hash links created by the earlier frontend.
export const routeFacetKeys = [
  'type', 'compatibility', 'project_type', 'category', 'maintenance_status',
  'development_status', 'author', 'security_coverage',
];
export const pageLength = 18;

const sortOptions = {
  popular: 'active_installs:desc,_text_match:desc',
  recent: 'changed:desc,_text_match:desc',
};

export function facetLabel(key, value) {
  return facetMap[key].labels?.[value] ?? value;
}

function facetFilter(key, values) {
  const literals = values.filter(value => value && !value.includes('`'))
    .map(value => '`' + value + '`');
  return literals.length ? key + ':=[' + literals.join(',') + ']' : '';
}

export async function searchProjects({ query, filters, page, sort, signal }) {
  const configuredUrl = import.meta.env.VITE_TYPESENSE_URL;
  const defaultUrl = import.meta.env.DEV ? '/typesense' :
    window.location.protocol === 'http:' ? 'http://' + window.location.hostname + ':8109' : '';
  const baseUrl = configuredUrl || defaultUrl;
  if (!baseUrl) throw new Error('The search endpoint has not been configured.');

  const collection = import.meta.env.VITE_TYPESENSE_COLLECTION || 'drupal_modules';
  const base = new URL(baseUrl.replace(/\/+$/, '') + '/', window.location.origin);
  const url = new URL('collections/' + encodeURIComponent(collection) + '/documents/search', base);
  const q = query.trim();
  const conditions = Object.keys(facetMap)
    .map(key => [key, facetFilter(key, filters[key] || [])])
    .filter(([, condition]) => condition);
  const params = new URLSearchParams({
    q: q && q !== '-' ? q : '*',
    query_by: 'title,project_machine_name,composer_package,description',
    query_by_weights: '10,8,6,1',
    text_match_type: 'max_weight',
    facet_by: Object.keys(facetMap).join(','),
    highlight_fields: 'none',
    max_facet_values: '30',
    page: String(page),
    per_page: String(pageLength),
  });
  if (Object.hasOwn(sortOptions, sort)) params.set('sort_by', sortOptions[sort]);

  const apiKey = import.meta.env.VITE_TYPESENSE_SEARCH_KEY;
  const headers = apiKey ? { 'X-TYPESENSE-API-KEY': apiKey } : {};

  async function fetchSearch(searchParams, exceptFacet) {
    const filter = conditions.filter(([key]) => key !== exceptFacet).map(([, value]) => value);
    if (filter.length) searchParams.set('filter_by', filter.join(' && '));
    const request = new URL(url);
    request.search = searchParams;
    const response = await fetch(request, { headers, signal });
    if (!response.ok) throw new Error('Search is unavailable (HTTP ' + response.status + ').');
    return response.json();
  }

  // Count each active facet with its own filter removed and all other filters applied.
  const [results, ...alternatives] = await Promise.all([
    fetchSearch(new URLSearchParams(params)),
    ...conditions.map(([key]) => {
      const facetParams = new URLSearchParams(params);
      facetParams.set('facet_by', key);
      facetParams.set('per_page', '0');
      facetParams.delete('page');
      facetParams.delete('sort_by');
      return fetchSearch(facetParams, key);
    }),
  ]);
  const { hits, found, facet_counts: facets } = results;
  const filteredCounts = new Map(facets.map(facet => [facet.field_name, facet.counts]));
  const counts = new Map(filteredCounts);
  for (const { facet_counts: groups } of alternatives) {
    for (const group of groups) counts.set(group.field_name, group.counts);
  }
  return {
    hits: hits.map(hit => hit.document),
    found,
    facets: Object.entries(facetMap).map(([key, { title }]) => {
      const selected = filters[key] || [];
      const items = (counts.get(key) || []).map(({ value, count }) => ({ value, count }));
      for (const value of selected) {
        if (!items.some(item => item.value === value)) {
          const match = filteredCounts.get(key)?.find(item => item.value === value);
          // A selected value can be outside the API's returned bucket limit.
          items.push({ value, count: match?.count ?? null });
        }
      }
      return { key, title, items };
    }).filter(({ key, items }) => items.length && (
      key !== 'type' || items.length > 1 || filters.type?.length
    )),
  };
}
