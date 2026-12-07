import { test } from 'node:test';

// Codeg extensions (kind 'extension', api/harness/extension.ts; Codeg's plan, section 10.2): the
// migration, the import and its binding to the manifest id, the manifest check, the tree hash, grants
// and consent fingerprint against Codeg's own test data (fixtures/codeg-extension/), the approval, what
// /resolve, install info and /config say, and the detail page.
//
// Placeholders, one per test S1 writes (skeleton/S0.tsv in the coordination repository). S1: pending.

// --- the migration (db/harness/0009_extensions.sql)
test.todo('the extensions migration keeps every item, version, file, tag, plugin member and release as it was');
test.todo('an extension item cannot be saved without its manifest id, and no other kind can have one');
test.todo('an extension id, once bound, cannot be changed or cleared');
test.todo('two items cannot be bound to the same extension id');

// --- finding and importing (importers/github.ts, extension.ts readExtension, extensionInput)
test.todo('every folder with codeg-extension.json at its root is found as an extension');
test.todo('an extension is imported hosted whole, with its grants, consent fingerprint and descriptor kept');
test.todo('an extension whose license does not let us hand out copies is not imported');
test.todo('an extension with a credential in it is not imported');
test.todo('an extension id whose publisher is not the item publisher is refused');
test.todo('a later import whose manifest names another id is refused and the item keeps its id');
test.todo('a second item claiming a bound extension id is refused');
test.todo('a re-import with the same tree hash makes no new revision');
test.todo('a package with a symbolic link is refused');

// --- the manifest check (extension.ts validateManifest)
test.todo('every manifest Codeg takes is taken, every one it refuses is refused');
test.todo('an unknown format, api, capability, hook, event or contribution is refused');

// --- limits (limits.ts EXTENSION_LIMITS, extension.ts normalizeExtensionPackage, extensionLimitProblems)
test.todo('an extension package is held to the extension limits, not the general ones');
test.todo('a runtime binary or panel spec over its limit is refused');

// --- tree hash, grants, fingerprint (fixtures/codeg-extension/*-vectors.json)
test.todo('every tree hash vector gives the same contentSha256');
test.todo('every tree hash vector Codeg calls invalid is refused');
test.todo('for files only, codegTreeHash equals treeHash');
test.todo('every grants vector gives the same canonical grant set, isCode, high impact list and fingerprints');
test.todo('every canonical JSON vector gives the same text');

// --- approval (catalog.ts, extension.ts extensionApprovals, scripts/harness-approve-exec.mjs)
test.todo('a code extension is approved only at an approved tree hash');
test.todo('a declarative extension is approved without an approval');
test.todo('the approval script takes an extension revision');

// --- what the API says (catalog.ts installInfo, versionState; routes.ts /config)
test.todo('install info of an extension carries InstallInfo.extension as Codeg reads it');
test.todo('VersionState.extension is part of stateSha256, and an approval given or taken back changes both');
test.todo('srn-fixtures.json reads as the API answers');
test.todo('/config gives extensions.limits while extensions are on and leaves them out while off');
test.todo('the extension kind is on the shelves and in /config kinds only while extensions are on');

// --- the detail page (extension.ts extensionPage)
test.todo('the detail page shows what an extension may do, whether it runs code and whether it is approved');
