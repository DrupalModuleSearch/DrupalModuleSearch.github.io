import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { createThemeSource, fetchProjects } from './drupal.mjs';
import { request } from './http.mjs';
import { fetchEcosystems, fetchMaintainers } from './project-metadata.mjs';
import { createSearchIndex } from './typesense.mjs';

const overlapSeconds = 300;
const publishBatchSize = 100;
const defaultEndpoint = 'https://new.drupal.org/jsonapi/node/project_module';
const defaultThemeEndpoint = 'https://www.drupal.org/api-d7/node.json';
const localKey = 'local-dev-only-key';

function positiveInteger(value, label, maximum = Number.MAX_SAFE_INTEGER) {
  const number = Number(value);
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(number) || number > maximum) {
    throw new Error(label + ' must be a positive integer up to ' + maximum);
  }
  return number;
}

function configuration() {
  try {
    process.loadEnvFile(fileURLToPath(new URL('.env', import.meta.url)));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const env = process.env;
  const endpoint = new URL(env.DRUPAL_PROJECTS_URL || defaultEndpoint);
  const port = env.TYPESENSE_PORT || '8108';
  const host = new URL(env.TYPESENSE_URL || 'http://127.0.0.1:' + port);
  const collection = env.TYPESENSE_COLLECTION || 'drupal_modules';
  const apiKey = env.TYPESENSE_API_KEY || localKey;
  if (apiKey === localKey && !['127.0.0.1', 'localhost', '[::1]'].includes(host.hostname)) {
    throw new Error('Set TYPESENSE_API_KEY when using a non-local Typesense server');
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(collection)) throw new Error('Invalid TYPESENSE_COLLECTION name');

  return {
    endpoint,
    themeEndpoint: new URL(env.DRUPAL_THEMES_URL || defaultThemeEndpoint),
    includeThemes: Boolean(env.DRUPAL_THEMES_URL) || endpoint.href === defaultEndpoint,
    host,
    collection,
    apiKey,
    pageSize: positiveInteger(env.DRUPAL_PAGE_SIZE || '50', 'DRUPAL_PAGE_SIZE', 50),
    statePath: resolve(env.SYNC_DB || fileURLToPath(new URL('data/sync.sqlite', import.meta.url))),
  };
}

function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    work();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

async function synchronize(db, config, options) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS projects (' +
    '  nid INTEGER PRIMARY KEY, document TEXT, seen_run INTEGER NOT NULL, pending INTEGER NOT NULL' +
    ');' +
    'CREATE INDEX IF NOT EXISTS projects_pending ON projects (nid) WHERE pending = 1;' +
    'CREATE TABLE IF NOT EXISTS release_checks (' +
    '  nid INTEGER PRIMARY KEY, compatibility TEXT NOT NULL, checked INTEGER NOT NULL, core_versions TEXT NOT NULL' +
    ');' +
    'CREATE TABLE IF NOT EXISTS project_details (nid INTEGER PRIMARY KEY, details TEXT NOT NULL, checked INTEGER NOT NULL);',
  );
  const getSetting = db.prepare('SELECT value FROM settings WHERE key = ?');
  const setSetting = db.prepare(
    'INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  );
  const target = JSON.stringify([config.endpoint.href, config.host.origin, config.collection]);
  const previousTarget = getSetting.get('target')?.value;
  if (previousTarget && previousTarget !== target) {
    throw new Error('This SQLite file belongs to a different Drupal endpoint or Typesense target. Use a different SYNC_DB.');
  }
  setSetting.run('target', target);

  // Existing catalogues predate project types and contain modules only.
  if (!db.prepare("PRAGMA table_info('projects')").all().some(column => column.name === 'project_type')) {
    db.exec("ALTER TABLE projects ADD COLUMN project_type TEXT NOT NULL DEFAULT 'project_module'");
  }

  if (!getSetting.get('sandbox-links-v1')) {
    transaction(db, () => {
      db.exec(`
        UPDATE projects
        SET document = json_set(document, '$.url', 'https://www.drupal.org/node/' || nid), pending = 1
        WHERE json_extract(document, '$.project_machine_name') = CAST(nid AS TEXT)
          AND json_extract(document, '$.url') = 'https://www.drupal.org/project/' || nid
      `);
      setSetting.run('sandbox-links-v1', '1');
    });
  }

  const sources = [];
  if (!options.compatibility && !options.metadata && options.kind !== 'theme') {
    sources.push({ type: 'project_module', endpoint: config.endpoint, prefix: '', label: 'modules' });
  }
  if (!options.compatibility && !options.metadata && (options.kind === 'theme' || (options.kind === 'all' && config.includeThemes))) {
    const stored = getSetting.get('theme.endpoint')?.value;
    if (stored && stored !== config.themeEndpoint.href) {
      throw new Error('This SQLite file belongs to a different Drupal theme endpoint. Use a different SYNC_DB.');
    }
    setSetting.run('theme.endpoint', config.themeEndpoint.href);
    sources.push({ type: 'project_theme', endpoint: config.themeEndpoint, prefix: 'theme.', label: 'themes', legacy: createThemeSource(request, config.themeEndpoint) });
  }

  for (const { prefix, label } of sources) {
    const saved = getSetting.get(prefix + 'scan')?.value;
    if (options.full && saved && !JSON.parse(saved).full) {
      throw new Error('An incremental scan for ' + label + ' is in progress. Resume it before starting a full scan.');
    }
  }

  const index = createSearchIndex(request, config.host, config.apiKey, config.collection);
  const withCompatibility = options.compatibility || options.fullEnrichment || Boolean(db.prepare('SELECT 1 FROM release_checks LIMIT 1').get());
  const withMetadata = options.metadata || options.fullEnrichment || Boolean(db.prepare('SELECT 1 FROM project_details LIMIT 1').get());
  await index.ensureExists(
    () => db.exec('UPDATE projects SET pending = 1 WHERE document IS NOT NULL'),
    withCompatibility,
    withMetadata,
  );

  const pending = db.prepare(
    'SELECT projects.nid, projects.document, release_checks.compatibility, project_details.details FROM projects ' +
    'LEFT JOIN release_checks USING(nid) LEFT JOIN project_details USING(nid) WHERE projects.pending = 1 ORDER BY projects.nid LIMIT ?',
  );
  const markPublished = db.prepare('UPDATE projects SET pending = 0 WHERE nid = ?');
  const removeTombstone = db.prepare('DELETE FROM projects WHERE nid = ?');
  const removeDetails = db.prepare('DELETE FROM project_details WHERE nid = ?');
  const removeReleaseCheck = db.prepare('DELETE FROM release_checks WHERE nid = ?');
  const saveProject = db.prepare(
    'INSERT INTO projects (nid, document, seen_run, pending, project_type) VALUES (?, ?, ?, 1, ?) ' +
    'ON CONFLICT(nid) DO UPDATE SET ' +
    'pending = CASE WHEN projects.document IS NOT excluded.document THEN 1 ELSE projects.pending END, ' +
    'document = excluded.document, project_type = excluded.project_type, ' +
    'seen_run = CASE WHEN excluded.seen_run > 0 THEN excluded.seen_run ELSE projects.seen_run END',
  );

  async function publishPending() {
    let count = 0;
    for (let rows = pending.all(publishBatchSize); rows.length; rows = pending.all(publishBatchSize)) {
      await index.publish(rows.map(row => {
        if (!row.document || (row.compatibility === null && row.details === null)) return row;
        const document = JSON.parse(row.document);
        if (row.compatibility !== null) document.compatibility = JSON.parse(row.compatibility);
        if (row.details !== null) Object.assign(document, JSON.parse(row.details));
        return { ...row, document: JSON.stringify(document) };
      }));
      transaction(db, () => {
        for (const row of rows) {
          if (row.document === null) {
            removeReleaseCheck.run(row.nid);
            removeDetails.run(row.nid);
            removeTombstone.run(row.nid);
          } else markPublished.run(row.nid);
        }
      });
      count += rows.length;
    }
    return count;
  }

  const replayed = await publishPending();
  if (replayed) console.log('Published ' + replayed + ' pending index changes.');

  async function syncCompatibility() {
    const { coreVersions, fetchReleaseFeed, releaseCompatibility } = await import('./releases.mjs');
    const versions = coreVersions(await fetchReleaseFeed(request, 'drupal') || {});
    if (!versions.length) throw new Error('Drupal core release feed returned no eligible stable versions');
    const signature = JSON.stringify([...versions].sort());
    const now = Math.floor(Date.now() / 1000);
    const cutoff = now - 30 * 86400;
    const candidates = db.prepare(
      "SELECT projects.nid, json_extract(document, '$.project_machine_name') AS name, compatibility " +
      "FROM projects LEFT JOIN release_checks USING(nid) WHERE document IS NOT NULL AND " +
      "(? OR (json_extract(document, '$.has_releases') = 1 AND " +
      "(checked IS NULL OR checked < ? OR core_versions <> ? OR " +
      "json_extract(document, '$.changed') > checked))) " +
      "AND (? IS NULL OR name = ?) AND (? OR checked IS NULL OR checked < ?) ORDER BY " +
      "COALESCE(checked, 0), json_extract(document, '$.active_installs') DESC, projects.nid LIMIT ?",
    );
    const getBatch = () => options.projects.length
      ? options.projects.map(name => {
        const row = candidates.get(1, cutoff, signature, name, name, 1, now, 1);
        if (!row) throw new Error('Project is missing from SQLite: ' + name);
        return row;
      })
      : candidates.all(0, cutoff, signature, null, null, 0, now, options.maxProjects);
    const saveReleaseCheck = db.prepare(
      'INSERT INTO release_checks VALUES (?, ?, ?, ?) ON CONFLICT(nid) DO UPDATE SET ' +
      'compatibility = excluded.compatibility, checked = excluded.checked, core_versions = excluded.core_versions',
    );
    const queue = db.prepare('UPDATE projects SET pending = 1 WHERE nid = ?');
    for (let rows = getBatch(); rows.length; rows = options.fullEnrichment ? getBatch() : []) {
      let published = 0;
      for (const [position, row] of rows.entries()) {
        const feed = await fetchReleaseFeed(request, row.name);
        const compatibility = JSON.stringify(feed ? releaseCompatibility(feed, versions) : []);
        transaction(db, () => {
          saveReleaseCheck.run(row.nid, compatibility, now, signature);
          if (compatibility !== row.compatibility) queue.run(row.nid);
        });
        if ((position + 1) % publishBatchSize === 0) published += await publishPending();
      }
      published += await publishPending();
      console.log('Checked ' + rows.length + ' release feeds. Published ' + published + ' compatibility updates.');
    }
  }

  async function syncMetadata() {
    const now = Math.floor(Date.now() / 1000);
    const candidates = db.prepare(`
      SELECT projects.nid, json_extract(document, '$.project_machine_name') AS name, details
      FROM projects LEFT JOIN project_details USING(nid)
      WHERE document IS NOT NULL
        AND (? OR checked IS NULL OR checked < ? OR json_extract(document, '$.changed') > checked)
        AND (? IS NULL OR name = ?) AND (? OR checked IS NULL OR checked < ?)
      ORDER BY COALESCE(checked, 0), json_extract(document, '$.active_installs') DESC, projects.nid
      LIMIT ?
    `);
    const cutoff = now - 30 * 86400;
    const getBatch = () => options.projects.length
      ? options.projects.map(name => {
        const row = candidates.get(1, cutoff, name, name, 1, now, 1);
        if (!row) throw new Error('Project is missing from SQLite: ' + name);
        return row;
      })
      : candidates.all(0, cutoff, null, null, 0, now, options.maxProjects);
    const save = db.prepare(
      'INSERT INTO project_details VALUES (?, ?, ?) ON CONFLICT(nid) DO UPDATE SET ' +
      'details = excluded.details, checked = excluded.checked',
    );
    const queue = db.prepare('UPDATE projects SET pending = 1 WHERE nid = ?');
    for (let rows = getBatch(); rows.length; rows = options.fullEnrichment ? getBatch() : []) {
      let published = 0;
      for (let offset = 0; offset < rows.length; offset += 50) {
        const batch = rows.slice(offset, offset + 50);
        const ecosystems = await fetchEcosystems(request, batch.map(row => row.nid));
        for (const row of batch) {
          const ecosystem = ecosystems.get(row.nid) ?? JSON.parse(row.details || '{}').ecosystem ?? [];
          const maintainers = await fetchMaintainers(request, row);
          const details = JSON.stringify({ ecosystem, maintainers });
          transaction(db, () => {
            save.run(row.nid, details, now);
            if (details !== row.details) queue.run(row.nid);
          });
        }
        published += await publishPending();
      }
      console.log('Checked ' + rows.length + ' projects. Published ' + published + ' ecosystem and maintainer updates.');
    }
  }

  if (options.compatibility) {
    await syncCompatibility();
    return;
  }
  if (options.metadata) {
    await syncMetadata();
    return;
  }

  const phase = options.fullEnrichment && getSetting.get('full-enrichment-phase')?.value;
  if (!phase) {
    for (const source of sources) await scanSource(source);
    if (options.fullEnrichment) setSetting.run('full-enrichment-phase', 'compatibility');
  }
  if (options.fullEnrichment) {
    if (phase !== 'metadata') {
      await syncCompatibility();
      setSetting.run('full-enrichment-phase', 'metadata');
    }
    await syncMetadata();
    db.prepare('DELETE FROM settings WHERE key = ?').run('full-enrichment-phase');
  }

  async function scanSource(source) {
    const lastSuccess = Number(getSetting.get(source.prefix + 'checkpoint')?.value ?? 0);
    const savedScan = getSetting.get(source.prefix + 'scan')?.value;
    const scan = savedScan ? JSON.parse(savedScan) : {
      full: options.full || !lastSuccess,
      generation: Number(getSetting.get(source.prefix + 'generation')?.value ?? 0) + 1,
      started: Math.floor(Date.now() / 1000),
      since: Math.max(lastSuccess - overlapSeconds, 0),
      cursor: 0,
    };
    if (!savedScan) {
      transaction(db, () => {
        setSetting.run(source.prefix + 'generation', String(scan.generation));
        setSetting.run(source.prefix + 'scan', JSON.stringify(scan));
      });
    }

    const mode = scan.full ? 'full' : 'incremental';
    console.log('Syncing ' + source.label + '.');
    console.log('Starting ' + mode + ' scan from ' + (source.legacy ? 'page ' : 'project ID ') + scan.cursor +
      (scan.full ? '.' : ' for changes since ' + new Date(scan.since * 1000).toISOString() + '.'));
    for (let page = 1; page <= options.maxPages; page += 1) {
      const { documents, cursor, done } = await (source.legacy
        ? source.legacy.fetch(config.pageSize, scan)
        : fetchProjects(request, source, config.pageSize, scan));
      if (scan.full && done && scan.cursor === 0 && !documents.length) {
        throw new Error('Drupal returned an empty full catalogue. Existing projects were preserved.');
      }

      scan.cursor = cursor;
      transaction(db, () => {
        for (const document of documents) {
          saveProject.run(Number(document.id), JSON.stringify(document), scan.full ? scan.generation : 0, source.type);
        }
        if (!done) setSetting.run(source.prefix + 'scan', JSON.stringify(scan));
      });

      if (done) {
        if (scan.full && source.legacy) {
          // Offset pages can shift when upstream removes a record. Confirm IDs
          // missing from the traversal before marking any theme for deletion.
          const missing = db.prepare(
            'SELECT nid FROM projects WHERE project_type = ? AND seen_run <> ? AND nid > ? ORDER BY nid LIMIT 50',
          );
          const markSeen = db.prepare('UPDATE projects SET seen_run = ? WHERE nid = ?');
          let checked = 0;
          for (let rows = missing.all(source.type, scan.generation, checked);
            rows.length;
            rows = missing.all(source.type, scan.generation, checked)) {
            const existing = await source.legacy.existingIds(rows.map(row => row.nid));
            transaction(db, () => {
              for (const id of existing) markSeen.run(scan.generation, id);
            });
            checked = rows.at(-1).nid;
          }
        }
        transaction(db, () => {
          if (scan.full) {
            db.prepare('UPDATE projects SET document = NULL, pending = 1 WHERE project_type = ? AND seen_run <> ?')
              .run(source.type, scan.generation);
          }
          setSetting.run(source.prefix + 'checkpoint', String(Math.max(lastSuccess, scan.started)));
          db.prepare('DELETE FROM settings WHERE key = ?').run(source.prefix + 'scan');
        });
      }

      const published = await publishPending();
      console.log('Page ' + page + ': received ' + documents.length + ', published ' + published +
        ', next cursor ' + cursor + '.');
      if (done) {
        console.log('Completed ' + mode + ' scan.');
        return;
      }
    }
    console.log('Page limit reached for ' + source.label + '. Run the sync again to resume.');
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    'max-pages': { type: 'string' },
    full: { type: 'boolean' },
    type: { type: 'string' },
    compatibility: { type: 'boolean' },
    metadata: { type: 'boolean' },
    project: { type: 'string', multiple: true },
    'max-projects': { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) {
    console.log('Usage: npm run sync -- [--full] [--max-pages N] [--type module|theme|all]\n' +
      'First run scans the catalogue. Later runs fetch changed projects. --full reconciles removals.\n' +
      'npm run sync -- (--compatibility | --metadata) [--max-projects N | --project NAME ...]');
    return;
  }

  const maxPages = values['max-pages'] === undefined
    ? Infinity
    : positiveInteger(values['max-pages'], '--max-pages');
  const kind = values.type ?? 'all';
  if (!['module', 'theme', 'all'].includes(kind)) throw new Error('--type must be module, theme, or all');
  const projects = [...new Set(values.project ?? [])];
  const compatibility = Boolean(values.compatibility);
  const metadata = Boolean(values.metadata);
  if (compatibility && metadata) throw new Error('Choose --compatibility or --metadata');
  if (!compatibility && !metadata && (projects.length || values['max-projects'] !== undefined)) {
    throw new Error('--project and --max-projects require --compatibility or --metadata');
  }
  if ((compatibility || metadata) && (values.full || values.type || values['max-pages'])) {
    throw new Error('Metadata and compatibility jobs run separately from the catalogue scan');
  }
  if (projects.length && values['max-projects'] !== undefined) {
    throw new Error('Choose --project or --max-projects');
  }
  const maxProjects = positiveInteger(values['max-projects'] ?? '100', '--max-projects', 1000);
  const fullEnrichment = Boolean(values.full) && !values.type && values['max-pages'] === undefined;
  const config = configuration();
  mkdirSync(dirname(config.statePath), { recursive: true });

  // A separate SQLite file lets this lock span requests while the catalogue commits each page.
  // SQLite releases the lock automatically if the process exits or is killed.
  const lock = new DatabaseSync(config.statePath + '.lock');
  try {
    try {
      lock.exec('BEGIN IMMEDIATE');
    } catch (error) {
      if (error.errcode === 5) throw new Error('A sync is already running for this SQLite file.');
      throw error;
    }
    const db = new DatabaseSync(config.statePath);
    try {
      await synchronize(db, config, { full: Boolean(values.full), maxPages, kind, compatibility, metadata, projects, maxProjects, fullEnrichment });
    } finally {
      db.close();
    }
  } finally {
    lock.close();
  }
}

main().catch(error => {
  console.error('Sync failed: ' + error.message);
  process.exitCode = 1;
});
