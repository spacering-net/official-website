import { test } from 'node:test';

// Advisories (db/harness/0009_extensions.sql, api/harness/advisories.ts, scripts/harness-advisory.mjs):
// what /resolve and install info tell about them, for any kind.
//
// Placeholders, one per test S1 writes (skeleton/S0.tsv in the coordination repository). S1: pending.

test.todo('an advisory reaches /resolve for the item and install info for the revisions it names');
test.todo('an advisory that lists no revisions names them all');
test.todo('a withdrawn advisory is no longer served');
test.todo('a retired or removed item answers /resolve without advisories');
test.todo('advisories for a hundred items are read in one statement');
