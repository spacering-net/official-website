-- Harness data version 11: Codeg's winter theme (codeg.theme-winter) joins the
-- examples the import takes from their releases. The repository's theme-sample
-- is something to copy from, not something to install, so it is left out.
UPDATE import_sources
   SET config = '{"skills":false,"track":"release","paths":["command-guard/dist","jira/dist","sentry/dist","theme-dusk/dist","theme-winter/dist"]}',
       updated_at = '2026-12-30T00:00:00.000Z'
 WHERE id = 'github:spacering-net/codeg-extension-examples';
