import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const envPath = fileURLToPath(new URL('.env', import.meta.url));

async function main() {
  try {
    process.loadEnvFile(envPath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const env = process.env;
  if (env.TYPESENSE_SEARCH_KEY) {
    console.log('TYPESENSE_SEARCH_KEY is already configured.');
    return;
  }

  const collection = env.TYPESENSE_COLLECTION || 'drupal_modules';
  if (!/^[a-zA-Z0-9_-]+$/.test(collection)) throw new Error('Invalid TYPESENSE_COLLECTION name');
  const response = await fetch('http://127.0.0.1:' + (env.TYPESENSE_PORT || '8108') + '/keys', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-TYPESENSE-API-KEY': env.TYPESENSE_API_KEY || 'local-dev-only-key',
    },
    body: JSON.stringify({
      description: 'LAN search gateway for ' + collection,
      actions: ['documents:search'],
      collections: [collection],
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error('Typesense rejected key creation with HTTP ' + response.status);
  const { value } = await response.json();
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error('Typesense returned an invalid search key');
  }
  appendFileSync(envPath, '\nTYPESENSE_SEARCH_KEY=' + value + '\n', { mode: 0o600 });
  console.log('Saved the collection-scoped search key in sync/.env.');
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
