<script setup>
import { computed, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import SearchFilters from './SearchFilters.vue';
import SearchResult from './SearchResult.vue';
import { facetLabel, facetMap, pageLength, routeFacetKeys, searchProjects } from '@/search';

const route = useRoute();
const router = useRouter();
const queryDraft = ref('');
const filtersDialog = ref(null);
const expandedFacets = ref({});

function toggleFacetGroup(key, open) {
  expandedFacets.value[key] = open;
}
const sortChoices = [
  { value: 'relevance', label: 'Relevance' },
  { value: 'popular', label: 'Most installed' },
  { value: 'recent', label: 'Recently updated' },
];

function decodeFacet(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const filters = computed(() => Object.fromEntries(Object.keys(facetMap).flatMap(key => {
  const value = route.params[key];
  if (typeof value !== 'string' || !value || value === '-') return [];
  const values = value.split(',').map(decodeFacet).filter(item => item.trim());
  return values.length ? [[key, values]] : [];
})));
const selected = computed(() => Object.entries(filters.value).flatMap(([key, values]) =>
  values.map(value => ({ key, value, label: facetLabel(key, value) })),
));
const query = computed(() => route.params.query === '-' ? '' : route.params.query || '');
const sort = computed(() => sortChoices.some(choice => choice.value === route.query.sort)
  ? route.query.sort
  : 'relevance',
);
const page = computed(() => {
  const number = Number(route.query.page);
  return Number.isSafeInteger(number) && number > 0 ? number : 1;
});

function searchLocation({ term = queryDraft.value.trim(), facets = filters.value, order = sort.value, number = 1 } = {}) {
  const params = { query: term || '-' };
  for (const key of routeFacetKeys) {
    params[key] = facets[key]?.map(encodeURIComponent).join(',') || '-';
  }
  for (const key of ['query', ...routeFacetKeys].reverse()) {
    if (params[key] !== '-') break;
    delete params[key];
  }
  return {
    name: 'search',
    params,
    query: {
      page: number === 1 ? undefined : String(number),
      sort: order === 'relevance' ? undefined : order,
    },
  };
}

let debounce;
function scheduleQuery() {
  clearTimeout(debounce);
  debounce = setTimeout(() => router.push(searchLocation()), 250);
}

function runQuery() {
  clearTimeout(debounce);
  router.push(searchLocation());
}

function toggleFilter(key, value) {
  clearTimeout(debounce);
  const values = filters.value[key] || [];
  if (expandedFacets.value[key] === undefined && (key === 'category' || values.length)) {
    expandedFacets.value[key] = true;
  }
  router.push(searchLocation({
    facets: {
      ...filters.value,
      [key]: values.includes(value) ? values.filter(item => item !== value) : [...values, value],
    },
  }));
}

function clearFilters() {
  clearTimeout(debounce);
  for (const { key } of selected.value) {
    if (expandedFacets.value[key] === undefined) expandedFacets.value[key] = true;
  }
  router.push(searchLocation({ facets: {} }));
}

const hits = ref([]);
const facets = ref([]);
const found = ref(0);
const loading = ref(true);
const error = ref('');
const refresh = ref(0);
const resultsHeading = ref(null);
const pageCount = computed(() => Math.ceil(found.value / pageLength));

function changePage(number) {
  clearTimeout(debounce);
  router.push(searchLocation({ number })).then(() => {
    resultsHeading.value?.focus();
    resultsHeading.value?.scrollIntoView({ block: 'start' });
  });
}

watch([() => route.fullPath, refresh], async (_, _previous, onCleanup) => {
  clearTimeout(debounce);
  queryDraft.value = query.value;
  loading.value = true;
  error.value = '';
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  try {
    const result = await searchProjects({
      query: query.value, filters: filters.value, page: page.value, sort: sort.value, signal: controller.signal,
    });
    if (controller.signal.aborted) return;
    hits.value = result.hits;
    facets.value = result.facets;
    found.value = result.found;
    if (page.value > 1 && page.value > pageCount.value) {
      await router.replace(searchLocation({ number: Math.max(1, pageCount.value) }));
    }
  } catch (reason) {
    if (controller.signal.aborted) return;
    error.value = reason.message || 'Search is unavailable.';
  } finally {
    if (!controller.signal.aborted) loading.value = false;
  }
}, { immediate: true });

onUnmounted(() => clearTimeout(debounce));
</script>

<template>
  <header class="site-header">
    <div class="container site-width">
      <RouterLink class="site-name" :to="{ name: 'search' }">
        <img src="/favicon-32x32.png" width="26" height="26" alt="">
        Drupal Module Search
      </RouterLink>
    </div>
  </header>

  <main class="container site-width">
    <section class="search-intro" aria-labelledby="search-title">
      <h1 id="search-title">Find a Drupal module or theme</h1>
      <form class="search-form" role="search" @submit.prevent="runQuery">
        <label class="visually-hidden" for="module-search">Search Drupal projects</label>
        <input
          id="module-search"
          v-model="queryDraft"
          class="form-control"
          type="search"
          placeholder="Search by name, package, or what you want to do"
          @input="scheduleQuery"
        >
        <button class="btn btn-primary" type="submit">Search</button>
      </form>
    </section>

    <div class="search-layout">
      <aside class="desktop-filters" aria-label="Search filters">
        <div class="filters-heading">
          <h2>Filters</h2>
          <button v-if="selected.length" class="btn btn-link" type="button" @click="clearFilters">Clear all</button>
        </div>
        <SearchFilters
          :facets="facets"
          :filters="filters"
          :expanded="expandedFacets"
          :query="query"
          @toggle="toggleFilter"
          @toggle-group="toggleFacetGroup"
        />
      </aside>

      <section class="results-section" aria-labelledby="results-title">
        <div class="results-toolbar">
          <h2 id="results-title" ref="resultsHeading" tabindex="-1" aria-live="polite">
            {{ loading ? 'Searching…' : error ? 'Search results' : found.toLocaleString() + (found === 1 ? ' project' : ' projects') }}
          </h2>
          <div class="result-actions">
            <button class="btn btn-outline-secondary mobile-filters" type="button" @click="filtersDialog.showModal()">
              Filters{{ selected.length ? ' (' + selected.length + ')' : '' }}
            </button>
            <label class="sort-control">
              <span>Sort by</span>
              <select class="form-select" :value="sort" @change="router.push(searchLocation({ order: $event.target.value }))">
                <option v-for="choice in sortChoices" :key="choice.value" :value="choice.value">{{ choice.label }}</option>
              </select>
            </label>
          </div>
        </div>

        <ul v-if="selected.length" class="selected-facets" aria-label="Selected filters">
          <li v-for="filter in selected" :key="filter.key + ':' + filter.value">
            <button
              class="filter-chip"
              type="button"
              :aria-label="'Remove ' + facetMap[filter.key].title + ' filter: ' + filter.label"
              @click="toggleFilter(filter.key, filter.value)"
            >
              {{ filter.label }} <span aria-hidden="true">×</span>
            </button>
          </li>
        </ul>

        <div v-if="error" class="alert alert-danger" role="alert">
          {{ error }} <button class="btn btn-link" type="button" @click="refresh++">Try again</button>
        </div>
        <div v-else class="project-list" :aria-busy="loading">
          <SearchResult v-for="project in hits" :key="project.id" :project="project" />
          <p v-if="!loading && !hits.length" class="empty-results">No projects match this search.</p>
        </div>

        <nav v-if="!loading && !error && pageCount > 1" class="page-navigation" aria-label="Results pages">
          <button class="btn btn-outline-secondary" type="button" :disabled="page === 1" @click="changePage(page - 1)">Previous</button>
          <span>Page {{ page.toLocaleString() }} of {{ pageCount.toLocaleString() }}</span>
          <button class="btn btn-outline-secondary" type="button" :disabled="page === pageCount" @click="changePage(page + 1)">Next</button>
        </nav>
      </section>
    </div>
  </main>

  <dialog ref="filtersDialog" class="filter-dialog" aria-labelledby="mobile-filter-title">
    <div class="filters-heading">
      <h2 id="mobile-filter-title">Filters</h2>
      <form method="dialog"><button class="btn-close" aria-label="Close filters"></button></form>
    </div>
    <button v-if="selected.length" class="btn btn-link" type="button" @click="clearFilters">Clear all</button>
    <SearchFilters
      :facets="facets"
      :filters="filters"
      :expanded="expandedFacets"
      :query="query"
      @toggle="toggleFilter"
      @toggle-group="toggleFacetGroup"
    />
    <form class="filter-dialog-actions" method="dialog"><button class="btn btn-primary">Show results</button></form>
  </dialog>
</template>
