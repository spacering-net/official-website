-- Harness data version 10: Codeg's example extensions, published from the
-- spacering-net organization (their ids are codeg.*, a prefix
-- EXTENSION_ID_PREFIXES gives spacering-net). The repository keeps built
-- packages only on its `dist` branch, under `dist-v<version>` tags, so the
-- import follows its GitHub releases, made on those tags, and takes only the
-- built folders: each example's source folder has a manifest too, with the
-- same id, and is not a package Codeg installs.
INSERT INTO import_sources (id, kind, url, config, created_at, updated_at) VALUES
  ('github:spacering-net/codeg-extension-examples', 'github', 'https://github.com/spacering-net/codeg-extension-examples',
   '{"skills":false,"track":"release","paths":["command-guard/dist","jira/dist","sentry/dist","theme-dusk/dist"]}',
   '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z');
