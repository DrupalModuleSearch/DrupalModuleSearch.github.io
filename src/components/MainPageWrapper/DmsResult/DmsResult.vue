<template>
  <div class="resultWrapper">
    <div class="result p-3 mb-4 bg-white shadow-sm border border-gray">
      <h3><a :href="hit.url">{{ hit.title }}</a></h3>
      <div class="badge-group mb-2">
        <span
          v-if="hit.type"
          class="badge rounded-pill bg-info"
        >
          <i class="fa fa-file-code-o" /> {{ formatFacetKey(hit.type, 'type') }}
        </span>
        <span
          v-if="hit.author"
          class="badge rounded-pill bg-secondary"
        >
          <i class="fa fa-user" /> {{ hit.author }}
        </span>
        <span
          v-if="hit.maintenance_status"
          class="badge rounded-pill bg-secondary"
        >
          <i class="fa fa-cog" /> {{ formatFacetKey(hit.maintenance_status, 'maintenance_status') }}
        </span>
        <span
          v-if="hit.development_status"
          class="badge rounded-pill bg-secondary"
        >
          <i class="fa fa-code" /> {{ formatFacetKey(hit.development_status, 'development_status') }}
        </span>
        <span
          v-for="category in hit.category"
          :key="category"
          class="badge rounded-pill bg-secondary"
        >
          <i class="fa fa-tag" /> {{ formatFacetKey(category, 'category') }}
        </span>
      </div>
      <p
        class="small body"
        v-if="hit.description"
      >
        {{ excerpt }}
      </p>
    </div>
  </div>
</template>

<script>
import Search from '@/search';

export default {
  props: {
    hit: {
      type: Object,
      required: true
    }
  },
  computed: {
    formatFacetKey() {
      return (value, aggregationKey) => {
        if (Search.facetMap[aggregationKey].labels && Search.facetMap[aggregationKey].labels[value]) {
          return Search.facetMap[aggregationKey].labels[value]
        }
        return value;
      }
    },
    excerpt() {
      const description = this.hit.description;
      return description.length > 280 ? description.slice(0, 280).trimEnd() + '…' : description;
    },
  },
};
</script>
