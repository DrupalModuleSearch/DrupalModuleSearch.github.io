import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchEcosystems, fetchMaintainers } from './project-metadata.mjs';

test('ecosystem links are resolved in batches and de-duplicated', async () => {
  const calls = [];
  async function request(url) {
    calls.push(url.searchParams.getAll('nid[]'));
    return Response.json(calls.length === 1 ? {
      list: [
        { nid: '1', field_project_ecosystem: [{ id: '3' }, { id: '3' }] },
        { nid: '2', field_project_ecosystem: [{ id: '3' }, { id: '4' }] },
      ],
      next: 'unused when all requested IDs were returned',
    } : { list: [{ nid: '3', title: 'Shared ecosystem' }] });
  }

  assert.deepEqual(await fetchEcosystems(request, [1, 2]), new Map([
    [1, ['Shared ecosystem']], [2, ['Shared ecosystem']],
  ]));
  assert.deepEqual(calls, [['1', '2'], ['3', '4']]);
});

test('maintainers come from the public roster, with sandbox routes skipped', async () => {
  let calls = 0;
  async function request(url) {
    calls += 1;
    assert.equal(url.pathname, '/project/example/maintainers.json');
    return Response.json({ 1: { name: 'Zed' }, 2: { name: 'Ada' }, 3: { name: 'Ada' } });
  }

  assert.deepEqual(await fetchMaintainers(request, { nid: 9, name: '9' }), []);
  assert.deepEqual(await fetchMaintainers(request, { nid: 9, name: 'example' }), ['Ada', 'Zed']);
  assert.equal(calls, 1);
});
