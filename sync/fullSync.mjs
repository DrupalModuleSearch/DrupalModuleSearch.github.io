import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { fetchProjects } from './drupal.mjs';
import { request } from './http.mjs';
import { createSearchIndex } from './typesense.mjs';

const overlapSeconds = 300;
const publishBatchSize = 100;
const defaultEndpoint = 'https://new.drupal.org/jsonapi/node/project_module';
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
    'CREATE INDEX IF NOT EXISTS projects_pending ON projects (nid) WHERE pending = 1;',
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

  const lastSuccess = Number(getSetting.get('checkpoint')?.value ?? 0);
  const savedScan = getSetting.get('scan')?.value;
  if (options.full && savedScan && !JSON.parse(savedScan).full) {
    throw new Error('An incremental scan is in progress. Resume it with npm run sync before starting a full scan.');
  }

  const index = createSearchIndex(request, config.host, config.apiKey, config.collection);
  await index.ensureExists(() => db.exec('UPDATE projects SET pending = 1 WHERE document IS NOT NULL'));

  const pending = db.prepare('SELECT nid, document FROM projects WHERE pending = 1 ORDER BY nid LIMIT ?');
  const markPublished = db.prepare('UPDATE projects SET pending = 0 WHERE nid = ?');
  const removeTombstone = db.prepare('DELETE FROM projects WHERE nid = ?');
  const saveProject = db.prepare(
    'INSERT INTO projects (nid, document, seen_run, pending) VALUES (?, ?, ?, 1) ' +
    'ON CONFLICT(nid) DO UPDATE SET ' +
    'pending = CASE WHEN projects.document IS NOT excluded.document THEN 1 ELSE projects.pending END, ' +
    'document = excluded.document, ' +
    'seen_run = CASE WHEN excluded.seen_run > 0 THEN excluded.seen_run ELSE projects.seen_run END',
  );

  async function publishPending() {
    let count = 0;
    for (let rows = pending.all(publishBatchSize); rows.length; rows = pending.all(publishBatchSize)) {
      await index.publish(rows);
      transaction(db, () => {
        for (const row of rows) {
          if (row.document === null) removeTombstone.run(row.nid);
          else markPublished.run(row.nid);
        }
      });
      count += rows.length;
    }
    return count;
  }

  const replayed = await publishPending();
  if (replayed) console.log('Published ' + replayed + ' pending index changes.');

  const scan = savedScan ? JSON.parse(savedScan) : {
    full: options.full || !lastSuccess,
    generation: Number(getSetting.get('generation')?.value ?? 0) + 1,
    started: Math.floor(Date.now() / 1000),
    since: Math.max(lastSuccess - overlapSeconds, 0),
    cursor: 0,
  };
  if (!savedScan) {
    transaction(db, () => {
      setSetting.run('generation', String(scan.generation));
      setSetting.run('scan', JSON.stringify(scan));
    });
  }

  const mode = scan.full ? 'full' : 'incremental';
  console.log('Starting ' + mode + ' scan after project ID ' + scan.cursor +
    (scan.full ? '.' : ' for changes since ' + new Date(scan.since * 1000).toISOString() + '.'));
  for (let page = 1; page <= options.maxPages; page += 1) {
    const { documents, cursor, done } = await fetchProjects(request, config.endpoint, config.pageSize, scan);
    if (scan.full && done && cursor === 0) {
      throw new Error('Drupal returned an empty full catalogue. Existing projects were preserved.');
    }

    scan.cursor = cursor;
    transaction(db, () => {
      for (const document of documents) {
        saveProject.run(Number(document.id), JSON.stringify(document), scan.full ? scan.generation : 0);
      }
      if (done) {
        if (scan.full) {
          db.prepare('UPDATE projects SET document = NULL, pending = 1 WHERE seen_run <> ?').run(scan.generation);
        }
        setSetting.run('checkpoint', String(Math.max(lastSuccess, scan.started)));
        db.exec("DELETE FROM settings WHERE key = 'scan'");
      } else {
        setSetting.run('scan', JSON.stringify(scan));
      }
    });

    const published = await publishPending();
    console.log('Page ' + page + ': received ' + documents.length + ', published ' + published +
      ', last project ID ' + cursor + '.');
    if (done) {
      console.log('Completed ' + mode + ' scan.');
      return;
    }
  }
  console.log('Page limit reached. Run npm run sync again to resume.');
}

async function main() {
  const { values } = parseArgs({ options: {
    'max-pages': { type: 'string' },
    full: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) {
    console.log('Usage: npm run sync -- [--full] [--max-pages N]\n' +
      'First run scans the catalogue. Later runs fetch changed projects. --full reconciles removals.');
    return;
  }

  const maxPages = values['max-pages'] === undefined
    ? Infinity
    : positiveInteger(values['max-pages'], '--max-pages');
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
      await synchronize(db, config, { full: Boolean(values.full), maxPages });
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
