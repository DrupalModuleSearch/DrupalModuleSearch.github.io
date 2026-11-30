import { createWebHashHistory, createRouter } from "vue-router";

import DrupalModuleSearch from '@/components/DrupalModuleSearch';
import Search from '@/search';

const pathParams = ['query'].concat(Search.routeFacetKeys).map((key) => `:${key}?`).join('/');
export default new createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: `/${pathParams}`,
      name: 'DrupalModuleSearch',
      component: DrupalModuleSearch,
      props: true,
    },
  ],
});
