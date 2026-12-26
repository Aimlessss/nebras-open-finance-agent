const assert = require('node:assert/strict');
const { test } = require('node:test');

test('raw download concurrency includes body reads and credentials never reach raw', async () => {
  const { resilientSpecFetch } = await import('../src/scripts/fetch-specs-resilient.mjs');
  let active = 0, peak = 0;
  const seen = [];
  const fakeFetch = async (input, init) => {
    seen.push([input, new Headers(init.headers).get('authorization')]);
    active++; peak = Math.max(peak, active);
    return new Response(new ReadableStream({
      async start(controller) {
        await new Promise(resolve => setTimeout(resolve, 10));
        active--; controller.enqueue(new TextEncoder().encode('yaml')); controller.close();
      }
    }));
  };
  const wrapped = resilientSpecFetch(fakeFetch, { maxConcurrent: 2 });
  const opts = { headers: { Authorization: 'Bearer dummy', Accept: 'text/plain' } };
  const bodies = await Promise.all(Array.from({length: 9}, (_, i) => wrapped('https://raw.githubusercontent.com/example/spec/main/' + i, opts).then(r => r.text())));
  assert.deepEqual(bodies, Array(9).fill('yaml'));
  assert.equal(peak, 2);
  assert.ok(seen.every(([, token]) => token === null));
  await (await wrapped('https://api.github.com/repos/example/spec', opts)).text();
  assert.equal(seen.at(-1)[1], 'Bearer dummy');
});

test('a failed request releases the slot and HTTP failures remain visible to upstream retry', async () => {
  const { resilientSpecFetch } = await import('../src/scripts/fetch-specs-resilient.mjs');
  let count = 0;
  const wrapped = resilientSpecFetch(async () => {
    if (++count === 1) throw new Error('network failure');
    return new Response('unavailable', { status: 503 });
  }, { maxConcurrent: 1 });
  const url = 'https://raw.githubusercontent.com/example/spec/main/x';
  const [failed, next] = await Promise.allSettled([wrapped(url), wrapped(url)]);
  assert.equal(failed.status, 'rejected');
  assert.equal(next.status, 'fulfilled');
  assert.equal(next.value.status, 503);
  assert.equal(await next.value.text(), 'unavailable');
});
