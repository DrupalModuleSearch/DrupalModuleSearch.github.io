<script setup>
import { ref, watch } from 'vue';
import { facetLabel, searchFacetValues } from '@/search';

const props = defineProps({
  facets: { type: Array, required: true },
  filters: { type: Object, required: true },
  expanded: { type: Object, required: true },
  query: { type: String, required: true },
});

defineEmits(['toggle', 'toggle-group']);

const more = ref({});
const facetTerms = ref({ author: '', category: '', ecosystem: '', maintainers: '' });
const matches = ref({});
const lookupLabels = {
  author: 'Search authors', category: 'Search categories',
  ecosystem: 'Search ecosystems', maintainers: 'Search maintainers',
};

watch([() => props.query, () => props.filters, facetTerms], (_, _previous, onCleanup) => {
  const controller = new AbortController();
  const terms = Object.entries(facetTerms.value).filter(([, value]) => value.trim());
  matches.value = {};
  const timer = setTimeout(async () => {
    await Promise.all(terms.map(async ([key, value]) => {
      try {
        const items = await searchFacetValues({
          key, term: value.trim(), query: props.query, filters: props.filters, signal: controller.signal,
        });
        if (!controller.signal.aborted) matches.value[key] = { items };
      } catch {
        if (!controller.signal.aborted) matches.value[key] = { error: true };
      }
    }));
  }, 250);
  onCleanup(() => {
    clearTimeout(timer);
    controller.abort();
  });
}, { deep: true });

function isOpen(key) {
  return props.expanded[key] ?? (key === 'category' || key === 'compatibility' || Boolean(props.filters[key]?.length));
}

function visibleItems(facet) {
  if (facetTerms.value[facet.key]?.trim()) return matches.value[facet.key]?.items || [];
  if (more.value[facet.key]) return facet.items;
  const limit = facet.key === 'category' ? 12 : 10;
  return facet.items.filter((item, index) => index < limit || props.filters[facet.key]?.includes(item.value));
}
</script>

<template>
  <p v-if="!facets.length" class="filter-empty">No filters for these results.</p>
  <p v-else class="filter-help">Choose any options within a group. All selected groups must match.</p>
  <details
    v-for="facet in facets"
    :key="facet.key"
    class="filter-group"
    :open="isOpen(facet.key)"
  >
    <summary @click.prevent="$emit('toggle-group', facet.key, !isOpen(facet.key))">{{ facet.title }}</summary>
    <p v-if="facet.key === 'compatibility'" class="filter-help">
      At least one eligible stable release for the selected Drupal series. Results reflect the releases indexed so far.
    </p>
    <a
      v-if="facet.key === 'security_coverage'"
      class="filter-help"
      href="https://www.drupal.org/drupal-security-team/security-advisory-process-and-permissions-policy"
    >How Drupal advisory coverage works</a>
    <p v-if="facet.key === 'ecosystem'" class="filter-help">Related projects listed on Drupal.org.</p>
    <p v-if="facet.key === 'maintainers'" class="filter-help">People listed as project maintainers on Drupal.org.</p>
    <input
      v-if="lookupLabels[facet.key]"
      v-model="facetTerms[facet.key]"
      class="form-control form-control-sm my-2"
      type="search"
      :aria-label="lookupLabels[facet.key]"
      :placeholder="lookupLabels[facet.key]"
    >
    <p v-if="facetTerms[facet.key]?.trim() && !visibleItems(facet).length" class="filter-help" role="status">
      {{ matches[facet.key]?.error ? 'Could not search these filters.' :
        matches[facet.key] ? 'No matching filter values.' : 'Searching filters…' }}
    </p>
    <label v-for="item in visibleItems(facet)" :key="item.value" class="facet-option">
      <input
        class="form-check-input"
        type="checkbox"
        :checked="filters[facet.key]?.includes(item.value)"
        @change="$emit('toggle', facet.key, item.value)"
      >
      <span>{{ facetLabel(facet.key, item.value) }}</span>
      <span v-if="item.count !== null" class="facet-count">{{ item.count.toLocaleString() }}</span>
    </label>
    <button
      v-if="!facetTerms[facet.key]?.trim() && (more[facet.key] || visibleItems(facet).length < facet.items.length)"
      type="button"
      class="btn btn-link facet-more"
      @click="more[facet.key] = !more[facet.key]"
    >{{ more[facet.key] ? 'Show fewer' : 'Show more' }}</button>
  </details>
</template>
