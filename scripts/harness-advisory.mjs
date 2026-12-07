#!/usr/bin/env node
// Advisories and takedowns (db/harness/0009_extensions.sql, api/harness/advisories.ts): what a maintainer
// tells the clients that installed an item. Codeg reads them with /resolve; for what it installed from
// Harness, 'disable' and 'remove' turn it off. This prints the item and its revisions, and on confirmation
// writes the advisory, and with --remove or --block also takes the item or the revisions down.
//
//   pnpm harness:advisory <publisher>/<name> --severity low|medium|high --action notify|disable|remove
//                         [--revisions 3,4] --summary-en "…" [--summary-zh "…"] [--note "…"] [--local] [--yes]
//                         [--block]   also block the revisions named (item_versions.status 'blocked')
//                         [--remove]  also take the item down (items.status 'removed')
//   pnpm harness:advisory <publisher>/<name> --list [--local]
//   pnpm harness:advisory --withdraw <advisory id> [--local] [--yes]
//
// --local works on the local D1 (wrangler's), otherwise on production's. Statements go through
// `npx wrangler d1 execute HARNESS_DB --local|--remote --json -c wrangler.jsonc --command <sql>`, as
// scripts/harness-approve-exec.mjs does; every change is also written to moderation_events.

// NOT_IMPLEMENTED(S1)
throw new Error('NOT_IMPLEMENTED(S1)');
