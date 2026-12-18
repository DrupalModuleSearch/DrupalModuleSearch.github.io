import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const runNode = promisify(execFile);
const script = fileURLToPath(new URL('./fullSync.mjs', import.meta.url));

function project(nid, title, changed = '2020-01-01T00:00:00Z') {
  return {
    id: String(nid),
    type: 'node--project_module',
    attributes: {
      drupal_internal__nid: nid,
      title,
      changed,
      field_project_machine_name: 'module_' + nid,
      body: { value: '<p>Search &amp; discovery.</p>' },
    },
    relationships: { field_module_categories: { data: [{ type: 'taxonomy_term--categories', id: 'cat' }] } },
  };
}

test('sync resumes, replays failed imports, and reconciles each project type independently', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'drupal-sync-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));

  let projects = [project(1, 'One'), project(2, 'Two'), project(3, 'Three')];
  const theme = nid => ({
    nid: String(nid), changed: '1577836800', type: 'project_theme', title: 'Theme ' + nid,
    field_project_machine_name: 'theme_' + nid, taxonomy_vocabulary_44: { id: '7' },
  });
  let themes = [theme(10), theme(11), theme(12)];
  let skippedTheme;
  let termRequests = 0;
  let collectionExists = false;
  let authorFacet = true;
  let compatibilityFacet = false;
  let metadataFacets = false;
  let failImport = true;
  const indexed = new Map();
  const fetches = [];
  const imports = [];
  const server = createServer(async (req, res) => {
    function reply(value, status = 200) {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    }

    const url = new URL(req.url, 'http://' + req.headers.host);
    if (url.pathname === '/projects') {
      const after = Number(url.searchParams.get('filter[after-id][condition][value]'));
      const since = Number(url.searchParams.get('filter[updated][condition][value]'));
      const limit = Number(url.searchParams.get('page[limit]'));
      fetches.push({ after, since });
      const eligible = projects.filter(p => p.attributes.drupal_internal__nid > after
        && Date.parse(p.attributes.changed) / 1000 >= since);
      reply({
        data: eligible.slice(0, limit),
        links: eligible.length > limit ? { next: { href: url.href } } : {},
        included: [{ type: 'taxonomy_term--categories', id: 'cat', attributes: { name: 'Testing' } }],
      });
    } else if (url.pathname === '/themes') {
      const ids = url.searchParams.getAll('nid[]');
      if (ids.length) {
        reply({ self: url.href, list: themes.filter(item => ids.includes(item.nid)) });
      } else {
        const sorted = themes.filter(item => item.nid !== skippedTheme);
        if (url.searchParams.get('direction') === 'DESC') {
          sorted.sort((a, b) => Number(b.changed) - Number(a.changed));
        }
        const page = Number(url.searchParams.get('page'));
        const limit = Number(url.searchParams.get('limit'));
        const next = new URL(url);
        next.host = 'classic.drupal.org';
        next.protocol = 'https:';
        next.searchParams.set('page', String(page + 1));
        reply({
          self: url.href,
          list: sorted.slice(page * limit, (page + 1) * limit),
          next: sorted.length > (page + 1) * limit ? next.href : undefined,
        });
      }
    } else if (url.pathname === '/taxonomy_term.json') {
      termRequests += 1;
      reply({ self: url.href, list: [{ tid: '7', name: 'Actively maintained' }] });
    } else if (url.pathname === '/collections') {
      collectionExists = true;
      req.resume();
      reply({});
    } else if (url.pathname === '/collections/modules') {
      if (req.method === 'PATCH') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const { fields } = JSON.parse(body);
        assert.deepEqual(fields, [
          { name: 'author', drop: true },
          { name: 'author', type: 'string', optional: true, facet: true },
        ]);
        authorFacet = true;
        reply({});
      } else {
        reply({ fields: [
          { name: 'author', facet: authorFacet },
          ...(compatibilityFacet ? [{ name: 'compatibility', facet: true }] : []),
          ...(metadataFacets ? [{ name: 'ecosystem', facet: true }, { name: 'maintainers', facet: true }] : []),
        ] }, collectionExists ? 200 : 404);
      }
    } else if (url.pathname.endsWith('/documents/import')) {
      let body = '';
      for await (const chunk of req) body += chunk;
      const documents = body.split('\n').map(line => JSON.parse(line));
      imports.push(documents.map(document => document.id));
      const results = documents.map(doc => {
        if (failImport && doc.id === '2') {
          failImport = false;
          return { success: false, error: 'simulated rejection' };
        }
        indexed.set(doc.id, doc);
        return { success: true };
      });
      res.end(results.map(result => JSON.stringify(result)).join('\n'));
    } else if (req.method === 'DELETE' && url.pathname.startsWith('/collections/modules/documents/')) {
      reply({}, indexed.delete(url.pathname.split('/').at(-1)) ? 200 : 404);
    } else {
      reply({}, 404);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;

  function sync(...args) {
    const kind = args.includes('--type') ? [] : ['--type', 'module'];
    return runNode(process.execPath, [script, ...kind, ...args], { env: {
      ...process.env,
      DRUPAL_PROJECTS_URL: origin + '/projects',
      DRUPAL_THEMES_URL: origin + '/themes',
      DRUPAL_PAGE_SIZE: '2',
      SYNC_DB: join(directory, 'state.sqlite'),
      TYPESENSE_URL: origin,
      TYPESENSE_API_KEY: 'test-key',
      TYPESENSE_COLLECTION: 'modules',
    } });
  }

  await assert.rejects(sync('--max-pages', '1'), { stderr: /Typesense rejected 1 documents: 2/ });
  assert.deepEqual([...indexed.keys()], ['1']);
  assert.deepEqual(fetches, [{ after: 0, since: 0 }]);

  const resumed = await sync('--max-pages', '1');
  assert.match(resumed.stdout, /Published 2 pending index changes/);
  assert.match(resumed.stdout, /Completed full scan/);
  assert.deepEqual(fetches.map(f => f.after), [0, 2]);
  assert.deepEqual(imports, [['1', '2'], ['1', '2'], ['3']]);
  assert.deepEqual(indexed.get('1').category, ['Testing']);
  assert.equal(indexed.get('1').description, 'Search & discovery.');

  authorFacet = false;
  const recent = new Date().toISOString();
  projects = [project(1, 'One Updated', recent), project(3, 'Three'), project(4, 'Four', recent)];
  await sync();
  assert.equal(authorFacet, true);
  assert.ok(fetches.at(-1).since > 0);
  assert.equal(indexed.get('1').title, 'One Updated');
  assert.ok(indexed.has('2'));
  assert.deepEqual(imports.at(-1), ['1', '4']);

  const unchanged = await sync();
  assert.match(unchanged.stdout, /published 0/);
  assert.deepEqual(imports.at(-1), ['1', '4']);
  assert.equal(imports.length, 4);

  await sync('--full', '--max-pages', '1');
  assert.ok(indexed.has('2'));
  await sync('--max-pages', '1');
  assert.deepEqual([...indexed.keys()].sort(), ['1', '3', '4']);

  collectionExists = false;
  indexed.clear();
  const rebuilt = await sync();
  assert.match(rebuilt.stdout, /Published 3 pending index changes/);
  assert.deepEqual([...indexed.keys()].sort(), ['1', '3', '4']);

  const partialThemes = await sync('--type', 'theme', '--max-pages', '1');
  assert.match(partialThemes.stdout, /Page limit reached for themes/);
  assert.deepEqual([...indexed.keys()].sort(), ['1', '10', '11', '3', '4']);

  const resumedThemes = await sync('--type', 'theme');
  assert.match(resumedThemes.stdout, /Starting full scan from page 1/);
  assert.equal(indexed.get('12').type, 'project_theme');
  assert.equal(indexed.get('10').maintenance_status, 'Actively maintained');

  themes = [themes[0], { ...themes[1], title: 'Theme 11 Updated', changed: String(Math.floor(Date.now() / 1000)) }];
  const delta = await sync('--type', 'theme');
  assert.match(delta.stdout, /Completed incremental scan/);
  assert.equal(indexed.get('11').title, 'Theme 11 Updated');
  assert.ok(indexed.has('12'));

  skippedTheme = '10';
  await sync('--type', 'theme', '--full');
  assert.deepEqual([...indexed.keys()].sort(), ['1', '10', '11', '3', '4']);
  assert.equal(termRequests, 4);

  await sync('--full');
  assert.ok(indexed.has('10'));
  assert.ok(indexed.has('11'));

  const db = new DatabaseSync(join(directory, 'state.sqlite'));
  db.prepare('INSERT INTO release_checks VALUES (?, ?, ?, ?)').run(1, '["11.4.x"]', 1, '[]');
  db.prepare('INSERT INTO project_details VALUES (?, ?, ?)').run(1, '{"ecosystem":["Example"],"maintainers":["Ada"]}', 1);
  db.close();
  compatibilityFacet = true;
  metadataFacets = true;
  projects[0] = project(1, 'One Updated Again', new Date().toISOString());
  await sync();
  assert.equal(indexed.get('1').title, 'One Updated Again');
  assert.deepEqual(indexed.get('1').compatibility, ['11.4.x']);
  assert.deepEqual(indexed.get('1').ecosystem, ['Example']);
  assert.deepEqual(indexed.get('1').maintainers, ['Ada']);

  const sandbox = project(5, 'A sandbox', new Date().toISOString());
  sandbox.attributes.field_project_machine_name = '5';
  projects.push(sandbox);
  await sync();
  assert.equal(indexed.get('5').url, 'https://www.drupal.org/node/5');

  const oldLink = { ...indexed.get('5'), url: 'https://www.drupal.org/project/5' };
  const legacyDb = new DatabaseSync(join(directory, 'state.sqlite'));
  legacyDb.prepare('UPDATE projects SET document = ? WHERE nid = 5').run(JSON.stringify(oldLink));
  legacyDb.prepare("DELETE FROM settings WHERE key = 'sandbox-links-v1'").run();
  legacyDb.close();
  indexed.set('5', oldLink);
  const repaired = await sync();
  assert.match(repaired.stdout, /Published 1 pending index changes/);
  assert.equal(indexed.get('5').url, 'https://www.drupal.org/node/5');

  projects[0].attributes.field_project_has_releases = true;
  const mockFetch = `
    const fetchOriginal = globalThis.fetch;
    globalThis.fetch = (input, options) => {
      const url = new URL(input);
      if (url.hostname === 'updates.drupal.org') {
        const name = url.pathname.split('/')[2];
        const version = name === 'drupal' ? '11.4.1' : '1.0.0';
        const branch = name === 'drupal' ? '11.4.' : '1.0.';
        return Promise.resolve(new Response('<project><short_name>' + name + '</short_name>'
          + '<project_status>published</project_status><supported_branches>' + branch + '</supported_branches>'
          + '<releases><release><version>' + version + '</version><status>published</status>'
          + '<core_compatibility>^11.4</core_compatibility></release></releases></project>'));
      }
      if (url.pathname === '/api-d7/node.json') return Promise.resolve(Response.json({list: []}));
      if (url.pathname.endsWith('/maintainers.json')) return Promise.resolve(Response.json({1:{name:'Full sync maintainer'}}));
      return fetchOriginal(input, options);
    };
  `;
  const enriched = await runNode(process.execPath, [script, '--full'], { env: {
    ...process.env,
    NODE_OPTIONS: '--import=data:text/javascript,' + encodeURIComponent(mockFetch),
    DRUPAL_PROJECTS_URL: origin + '/projects',
    DRUPAL_THEMES_URL: origin + '/themes',
    DRUPAL_PAGE_SIZE: '2',
    SYNC_DB: join(directory, 'state.sqlite'),
    TYPESENSE_URL: origin,
    TYPESENSE_API_KEY: 'test-key',
    TYPESENSE_COLLECTION: 'modules',
  } });
  assert.match(enriched.stdout, /Checked .* release feeds/);
  assert.match(enriched.stdout, /Checked .* projects/);
  assert.deepEqual(indexed.get('1').compatibility, ['11.4.x']);
  assert.deepEqual(indexed.get('1').maintainers, ['Full sync maintainer']);
  const finishedDb = new DatabaseSync(join(directory, 'state.sqlite'), { readOnly: true });
  assert.equal(finishedDb.prepare("SELECT value FROM settings WHERE key = 'full-enrichment-phase'").get(), undefined);
  finishedDb.close();
});
