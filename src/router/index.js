import { createRouter, createWebHashHistory } from 'vue-router';
import DrupalModuleSearch from '@/components/DrupalModuleSearch.vue';
import { routeFacetKeys } from '@/search';

const pathParams = ['query', ...routeFacetKeys].map(key => ':' + key + '?').join('/');

export default createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/' + pathParams, name: 'search', component: DrupalModuleSearch },
  ],
});
