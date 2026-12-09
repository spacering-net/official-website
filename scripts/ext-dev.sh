#!/usr/bin/env bash
# A local SRN for Codeg extension work (Codeg's plan, section 11.9): applies
# both databases' migrations to wrangler's local state (.wrangler/state, the
# same `pnpm db:migrate` uses), then serves the site and the Harness API with
# `astro dev`, whose Cloudflare platform proxy gives it the local D1, R2 and
# queue bindings. Nothing remote is touched.
#
#   scripts/ext-dev.sh [--migrate-only]      (or: pnpm ext:dev)
#
# Environment:
#   PORT  the dev server's port (default 4321)
#   HOST  the address it listens on (default localhost: Codeg's debug build
#         takes http only for loopback, and astro may bind ::1 only)
#
# Point a debug build of Codeg (codeg-server or the desktop app) at it with
#   CODEG_SRN_ORIGIN=http://localhost:4321
# (release builds ignore that variable). Put local values in .dev.vars (see
# .dev.vars.example); a switch such as HARNESS_EXTENSIONS=on goes there too,
# overriding wrangler.jsonc's vars. Approve an imported code extension on the
# local database with `pnpm harness:approve-exec <publisher>/<name> <revision> --local`.
set -euo pipefail

cd "$(dirname "$0")/.."

PORT="${PORT:-4321}"
HOST="${HOST:-localhost}"

if [[ ! -d node_modules ]]; then
  echo "no node_modules here: run \`pnpm install\` first" >&2
  exit 1
fi

pnpm exec wrangler d1 migrations apply DB --local -c wrangler.jsonc
pnpm exec wrangler d1 migrations apply HARNESS_DB --local -c wrangler.jsonc

if [[ "${1:-}" == "--migrate-only" ]]; then
  exit 0
fi

echo "SRN at http://${HOST}:${PORT} (Codeg: CODEG_SRN_ORIGIN=http://localhost:${PORT})" >&2
exec pnpm exec astro dev --host "${HOST}" --port "${PORT}"
