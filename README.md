# Drupal Module Search

A Vue frontend and Typesense catalogue for discovering Drupal modules and themes.

[![Build and Deploy site](https://github.com/DrupalModuleSearch/DrupalModuleSearch.github.io/actions/workflows/deploy.yml/badge.svg)](https://github.com/DrupalModuleSearch/DrupalModuleSearch.github.io/actions/workflows/deploy.yml)

## Local catalogue sync

The sync requires Node.js **22.13 or newer** and Docker Compose. It uses Node's built-in SQLite and HTTP support.

From the repository root:

```bash
docker compose -f sync/docker-compose.yml up -d
npm run sync -- --max-pages 2
```

The first run reads Drupal.org’s public JSON:API for modules and its legacy REST API for themes. The two feeds have separate checkpoints and share one search collection. A bounded run saves its place. Run `npm run sync` again to continue, or repeat the page limit for another sample. After the first complete scan, that command fetches recent changes with a five-minute overlap and republishes changed records. `npm run fullSync` also removes entries no longer published on Drupal.org, after the catalogue traversal completes. Run it periodically to catch removals and category or status label changes. If an incremental scan is in progress, finish it first.

Use `npm run sync -- --type theme` to seed or update only themes. `--type module` runs only modules. Without a type argument, the job syncs both feeds. `--max-pages` limits each selected feed independently. The theme feed provides status and advisory coverage but does not expose current install totals.

Typesense stores its index in a named Docker volume. SQLite keeps the catalogue, scan cursor and pending index changes in `sync/data/sync.sqlite`. Rerun the sync to retry a failed import. If the Typesense collection is missing, the sync creates it and republishes the SQLite catalogue. Keep one SQLite file per Drupal endpoint and Typesense collection.

Copy [sync/.env.example](sync/.env.example) to `sync/.env` to override defaults. When using that file, pass `--env-file sync/.env` to Docker Compose before `-f`. The default Typesense admin key is for the local loopback API only.

## Drupal version filter

Run this alongside the catalogue sync as a separate, non-overlapping job. Release indexing requires the npm dependencies (`npm ci --omit=dev` is sufficient on a sync-only host).

```bash
npm run sync -- --compatibility --max-projects 100
npm run sync -- --compatibility --project gin --project pathauto
```

The worker checks releases serially and saves progress in the same SQLite file. Batches prioritise unchecked projects, then refresh old checks after 30 days, when the project changes, or when the set of eligible core releases changes. The default batch is 100 projects. The optional `--project` arguments recheck named projects directly.

The filter matches projects with at least one published stable release from a supported project branch that matches a published stable Drupal core version in the displayed series. Releases marked insecure in Drupal's update feed are excluded. A match is evidence for some version in the series, and the filter does not check compatibility with a particular site's other dependencies. Missing or unsupported release data leaves the project unclassified.

Once the index has sufficient coverage, set `TYPESENSE_COMPATIBILITY` to `true` in GitHub repository variables and rebuild Pages. For a local preview, set `VITE_TYPESENSE_COMPATIBILITY=true` before running Vite or building. A catalogue seeded only with project metadata can still use the frontend without the filter.

## Frontend on the LAN

Start the loopback Typesense service first, then create its collection-scoped search key and start the LAN gateway.

```bash
node sync/createSearchKey.mjs
docker compose --env-file sync/.env -f sync/docker-compose.yml --profile lan up -d
```

The gateway binds to `0.0.0.0:8109` and serves health and search. Imports and admin calls use `127.0.0.1:8108`. The gateway uses the search key itself, so the LAN frontend needs no key in its bundle.

Install the locked npm dependencies and run the Vite development server. The development server proxies searches to the local Typesense gateway.

```bash
nvm use
npm ci
npm run dev -- --host 0.0.0.0
```

Open `http://localhost:5173` or use the host’s LAN IP on the same port. Set `TYPESENSE_DEV_PROXY` before starting Vite to use a different development gateway. Run `npm run build` to emit a static site to `dist`. Static HTTP builds default to the Typesense gateway on port 8109 of the same host. Set `VITE_TYPESENSE_URL` before building to use a different endpoint.

For GitHub Pages, set the `TYPESENSE_URL` repository variable to the public HTTPS search endpoint. The workflow also accepts optional `TYPESENSE_COLLECTION` and `TYPESENSE_SEARCH_KEY` repository variables. The latter is bundled into the frontend and should only be a search-only key. The deploy step waits for the endpoint variable to be configured.

Run the sync regression test with `node --test sync/*.test.mjs`.
