# Drupal Module Search

A Vue frontend and Typesense catalogue for discovering Drupal modules.

[![Build and Deploy site](https://github.com/DrupalModuleSearch/DrupalModuleSearch.github.io/actions/workflows/deploy.yml/badge.svg)](https://github.com/DrupalModuleSearch/DrupalModuleSearch.github.io/actions/workflows/deploy.yml)

## Local catalogue sync

The sync requires Node.js **22.13 or newer** and Docker Compose. It uses Node's built-in SQLite and HTTP support.

From the repository root:

```bash
docker compose -f sync/docker-compose.yml up -d
npm run sync -- --max-pages 2
```

The first run walks Drupal.org's public JSON:API module catalogue. A bounded run saves its place. Run `npm run sync` again to continue, or repeat the page limit for another sample. After the first complete scan, that command fetches recent changes with a five-minute overlap and republishes changed records. `npm run fullSync` also removes entries no longer published on Drupal.org, after the catalogue traversal completes. Run it periodically to catch removals and category or status label changes. If an incremental scan is in progress, finish it first.

Typesense stores its index in a named Docker volume. SQLite keeps the catalogue, scan cursor and pending index changes in `sync/data/sync.sqlite`. Rerun the sync to retry a failed import. If the Typesense collection is missing, the sync creates it and republishes the SQLite catalogue. Keep one SQLite file per Drupal endpoint and Typesense collection. The indexed Drupal core bounds describe project-level metadata. Release-specific compatibility is still open.

Copy [sync/.env.example](sync/.env.example) to `sync/.env` to override defaults. When using that file, pass `--env-file sync/.env` to Docker Compose before `-f`. The default Typesense admin key is for the local loopback API only.

## Frontend on the LAN

Start the loopback Typesense service first, then create its collection-scoped search key and start the LAN gateway.

```bash
node sync/createSearchKey.mjs
docker compose --env-file sync/.env -f sync/docker-compose.yml --profile lan up -d
```

The gateway binds to `0.0.0.0:8109` and serves health and search. Imports and admin calls use `127.0.0.1:8108`. The gateway uses the search key itself, so the LAN frontend needs no key in its bundle.

Install the locked Vue dependencies and serve a static build. Yarn needs `--ignore-engines` for the existing Vue CLI toolchain on Node 22.

```bash
corepack yarn@1.22.22 install --frozen-lockfile --ignore-engines
npm run build
python3 -m http.server 8080 --bind 0.0.0.0 --directory dist
```

Open `http://<host-LAN-IP>:8080`. By default on HTTP, the UI uses port 8109 on the same host. Set `VUE_APP_TYPESENSE_URL` before building to use a different URL or LAN port. To work on the UI in development, use `npm run serve`.

For GitHub Pages, set the `TYPESENSE_URL` repository variable to the public HTTPS search endpoint. The workflow also accepts optional `TYPESENSE_COLLECTION` and `TYPESENSE_SEARCH_KEY` repository variables. The latter is bundled into the frontend and should only be a search-only key. The deploy step waits for the endpoint variable to be configured.

Run the sync regression test with `node --test sync/sync.test.mjs`.
