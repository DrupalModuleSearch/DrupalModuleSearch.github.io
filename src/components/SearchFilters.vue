<script setup>
import { ref } from 'vue';
import { facetLabel } from '@/search';

const props = defineProps({
  facets: { type: Array, required: true },
  filters: { type: Object, required: true },
  expanded: { type: Object, required: true },
});

defineEmits(['toggle', 'toggle-group']);

const more = ref({});

function isOpen(key) {
  return props.expanded[key] ?? (key === 'category' || Boolean(props.filters[key]?.length));
}

function visibleItems(facet) {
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
    <a
      v-if="facet.key === 'security_coverage'"
      class="filter-help"
      href="https://www.drupal.org/drupal-security-team/security-advisory-process-and-permissions-policy"
    >How Drupal advisory coverage works</a>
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
      v-if="more[facet.key] || visibleItems(facet).length < facet.items.length"
      type="button"
      class="btn btn-link facet-more"
      @click="more[facet.key] = !more[facet.key]"
    >{{ more[facet.key] ? 'Show fewer' : 'Show more' }}</button>
  </details>
</template>
