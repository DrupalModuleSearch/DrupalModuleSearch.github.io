<template>
  <div
    id="wrapper"
    :class="{ sidebarToggled: sidebarExpanded }"
  >
    <DmsSidebar
      @toggleSidebar="toggleSidebar"
      @runSearch="updateQuery"
      @toggleFacet="toggleFacet"
      :aggregations="aggregations"
      :query="$route.params.query"
    />
    <MainPageWrapper
      :hits="hits"
      :has-more="hasMore"
      :search-error="searchError"
      :search-in-progress="searchInProgress"
      :load-more="loadMore"
      :reset-toggle="resetToggle"
    />
  </div>
</template>

<script>
import DmsSidebar from '@/components/DmsSidebar/DmsSidebar';
import MainPageWrapper from '@/components/MainPageWrapper/MainPageWrapper';
import Search from '@/search';

export default {
  components: {
    DmsSidebar,
    MainPageWrapper,
  },
  data() {
    return {
      sidebarExpanded: false,
      hits: [],
      hasMore: false,
      searchError: '',
      requestVersion: 0,
      aggregations: null,
      page: 0,
      resetToggle: false,
      searchInProgress: false,
    };
  },
  methods: {
    async loadMore($state) {
      if (this.searchInProgress) return;

      const version = this.requestVersion;
      const nextPage = this.page + 1;
      $state.loading();
      this.searchInProgress = true;
      try {
        const response = await Search.search(nextPage);
        if (version !== this.requestVersion) return;
        this.page = nextPage;
        this.hits.push(...response.hits);
        if (response.hasMore) $state.loaded();
        else $state.complete();
        this.hasMore = response.hasMore;
      } catch {
        if (version === this.requestVersion) $state.error();
      } finally {
        if (version === this.requestVersion) this.searchInProgress = false;
      }
    },
    toggleSidebar() {
      this.sidebarExpanded = !this.sidebarExpanded;
    },
    updateQuery(query) {
      Search.query = query;
      this.updateRoute();
    },
    updateRoute() {
      // Params starts with query.
      const params = { query: Search.query };
      if (params.query === undefined || params.query.length === 0) {
        params.query = '-';
      }

      // Now add a param for each of the facetMap. Each param will be at least '-'.
      Search.routeFacetKeys.forEach((key) => {
        params[key] = '-';
        if (Search.activeFacets[key] && Search.activeFacets[key].length) {
          params[key] = Search.activeFacets[key].map(encodeURIComponent).join(',');
        }
      });

      // Strip any trailing - placeholders from the URL
      ['query', ...Search.routeFacetKeys].reverse().some((key) => {
        if (params[key] === '-') {
          // Remove key
          delete params[key];
          return false;
        }
        return true;
      });

      // Set the route. This event will cause the properties on this component
      // to get set via the router. This triggers the watched route params.
      this.$router.push({
        name: 'DrupalModuleSearch',
        params,
      });
    },
    toggleFacet(key, value) {
      Search.activeFacets[key] = Search.activeFacets[key] || [];

      // If this value exists in the array, splice it out.
      const existingIndex = Search.activeFacets[key].indexOf(value);
      if (existingIndex !== -1) {
        Search.activeFacets[key].splice(existingIndex, 1);
      } else {
        // Otherwise push it in.
        Search.activeFacets[key].push(value);
      }

      this.updateRoute();
    },
  },
  watch: {
    '$route.params': {
      immediate: true,
      async handler(routeParams) {
        Object.keys(Search.facetMap).forEach((key) => {
          if (routeParams[key] && routeParams[key] !== '-') {
            Search.activeFacets[key] = routeParams[key].split(',').map(value => {
              try {
                return decodeURIComponent(value);
              } catch {
                return value;
              }
            });
          } else {
            Search.activeFacets[key] = null;
          }
        });

        if (routeParams.query === undefined || routeParams.query.length === 0 || routeParams.query === '-') {
          Search.query = undefined;
        } else {
          Search.query = routeParams.query;
        }

        const version = ++this.requestVersion;
        this.page = 0;
        this.hits = [];
        this.hasMore = false;
        this.searchInProgress = true;
        this.searchError = '';
        this.resetToggle = !this.resetToggle;

        try {
          const response = await Search.search(0);
          if (version !== this.requestVersion) return;
          this.hits = response.hits;
          this.aggregations = response.aggregations;
          this.hasMore = response.hasMore;
        } catch (error) {
          if (version !== this.requestVersion) return;
          this.aggregations = [];
          this.searchError = error.message || 'Search is unavailable.';
        } finally {
          if (version === this.requestVersion) this.searchInProgress = false;
        }
      },
    },
  },
};
</script>
