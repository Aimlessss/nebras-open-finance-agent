import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

// The upstream fetcher starts every YAML download in a category at once.
// Limit raw asset traffic (including body reads), without changing its version
// selection or manifest logic. Its own bounded retry loop remains in charge.
export function resilientSpecFetch(fetcher = globalThis.fetch, { maxConcurrent = 4, timeoutMs = 30_000 } = {}) {
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) throw new Error('Invalid concurrency');
  let active = 0;
  const waiters = [];
  async function acquire() {
    if (active < maxConcurrent) { active++; return; }
    await new Promise(resolve => waiters.push(resolve));
  }
  function release() {
    const next = waiters.shift();
    if (next) next(); else active--;
  }
  return async function specFetch(input, init = {}) {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.origin !== 'https://raw.githubusercontent.com') return fetcher(input, init);
    await acquire();
    try {
      const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined));
      // Public raw assets need no repository token.
      headers.delete('authorization');
      const deadline = AbortSignal.timeout(timeoutMs);
      const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
      const response = await fetcher(input, { ...init, headers, signal, redirect: 'error' });
      // Hold the slot through the body transfer, not just through HTTP headers.
      const body = response.body === null ? null : await response.arrayBuffer();
      return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
    } finally {
      release();
    }
  };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  const script = process.argv[2];
  if (!script) throw new Error('Provide the upstream fetch-openapi-specs.mjs path');
  globalThis.fetch = resilientSpecFetch();
  process.argv = [process.argv[0], script, ...process.argv.slice(3)];
  await import(pathToFileURL(resolve(script)).href);
}
