import { setTimeout as delay } from 'node:timers/promises';

export async function request(url, options = {}, allowedStatuses = []) {
  for (let attempt = 0; ; attempt += 1) {
    let response;
    try {
      response = await fetch(url, {
        ...options,
        headers: {
          'user-agent': 'DrupalModuleSearch/1.0 (+https://drupalmodulesearch.github.io/)',
          ...options.headers,
        },
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      if (attempt >= 3) throw new Error('Request failed for ' + url.origin + url.pathname, { cause: error });
      await delay(1000 * 2 ** attempt);
      continue;
    }

    if (response.ok || allowedStatuses.includes(response.status)) return response;

    const retryAfter = response.headers.get('retry-after');
    await response.body?.cancel();
    const transient = response.status === 408 || response.status === 429 || response.status >= 500;
    if (attempt >= 3 || !transient) {
      throw new Error('HTTP ' + response.status + ' for ' + url.origin + url.pathname);
    }

    const wait = retryAfter == null ? 0 : /^\d+$/.test(retryAfter)
      ? Number(retryAfter) * 1000
      : Date.parse(retryAfter) - Date.now();
    if (wait > 60_000) throw new Error(url.origin + ' requested a retry delay over 60 seconds. Resume the sync later.');
    await delay(Math.max(1000 * 2 ** attempt, wait || 0));
  }
}
