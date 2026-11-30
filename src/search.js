const facetMap = {
  type: { title: 'Type', labels: { project_module: 'Module', project_theme: 'Theme' } },
  category: { title: 'Categories' },
  maintenance_status: { title: 'Maintenance Status' },
  development_status: { title: 'Development Status' },
  author: { title: 'Authors' },
  security_coverage: { title: 'Security Advisory Coverage' },
};
// Keep the original positional hash parameters readable by the router.
const routeFacetKeys = [
  'type', 'compatibility', 'project_type', 'category', 'maintenance_status',
  'development_status', 'author', 'security_coverage',
];
const activeFacets = {};
const pageLength = 18;

function facetFilter(key, values) {
  // Typesense quotes special characters with backticks, so only quote values
  // that cannot close the literal.
  const literals = values.filter(value => value && !value.includes('`')).map(value => '`' + value + '`');
  return literals.length ? key + ':=[' + literals.join(',') + ']' : '';
}

async function search(page) {
  const configuredUrl = process.env.VUE_APP_TYPESENSE_URL;
  const baseUrl = configuredUrl ||
    (window.location.protocol === 'http:' ? 'http://' + window.location.hostname + ':8109' : '');
  if (!baseUrl) throw new Error('The search endpoint has not been configured.');

  const collection = process.env.VUE_APP_TYPESENSE_COLLECTION || 'drupal_modules';
  const url = new URL(
    'collections/' + encodeURIComponent(collection) + '/documents/search',
    baseUrl.replace(/\/+$/, '') + '/',
  );
  const q = (this.query || '').trim();
  const filters = Object.keys(facetMap).map(key => facetFilter(key, activeFacets[key] || [])).filter(Boolean);
  url.search = new URLSearchParams({
    q: q && q !== '-' ? q : '*',
    query_by: 'title,project_machine_name,composer_package,description',
    query_by_weights: '10,8,6,1',
    text_match_type: 'max_weight',
    facet_by: Object.keys(facetMap).join(','),
    highlight_fields: 'none',
    page: String(page + 1),
    per_page: String(pageLength),
  });
  if (filters.length) url.searchParams.set('filter_by', filters.join(' && '));

  const key = process.env.VUE_APP_TYPESENSE_SEARCH_KEY;
  const response = await fetch(url.href, { headers: key ? { 'X-TYPESENSE-API-KEY': key } : {} });
  if (!response.ok) throw new Error('Search is unavailable (HTTP ' + response.status + ').');

  const { hits, found, facet_counts: facets } = await response.json();
  return {
    hits: hits.map(hit => hit.document),
    hasMore: (page + 1) * pageLength < found,
    aggregations: facets.map(facet => {
      const facetKey = facet.field_name;
      const selected = activeFacets[facetKey] || [];
      const items = facet.counts.map(({ value, count }) => ({
        key: value, doc_count: count, refined: selected.includes(value),
      }));
      for (const value of selected) {
        if (!items.some(item => item.key === value)) items.push({ key: value, doc_count: 0, refined: true });
      }
      return {
        key: facetKey,
        name: facetMap[facetKey].title,
        items,
        isRefined: selected.length > 0,
      };
    }),
  };
}

export default { search, facetMap, routeFacetKeys, activeFacets, query: '' };
