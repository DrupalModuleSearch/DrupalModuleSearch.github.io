import { createApp } from 'vue';
import 'bootstrap/dist/css/bootstrap.min.css';
import './assets/search.css';
import App from './App.vue';
import router from './router';

const colorPreference = window.matchMedia('(prefers-color-scheme: dark)');
function applyColorPreference({ matches }) {
  document.documentElement.dataset.bsTheme = matches ? 'dark' : 'light';
}

applyColorPreference(colorPreference);
colorPreference.addEventListener('change', applyColorPreference);

createApp(App).use(router).mount('#app');
