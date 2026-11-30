import { fileURLToPath, URL } from 'node:url';
import vue from '@vitejs/plugin-vue';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'TYPESENSE_');

  return {
    plugins: [vue()],
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    server: {
      proxy: {
        '/typesense': {
          target: env.TYPESENSE_DEV_PROXY || 'http://127.0.0.1:8109',
          changeOrigin: true,
          rewrite: path => path.replace(/^\/typesense/, ''),
        },
      },
    },
  };
});
