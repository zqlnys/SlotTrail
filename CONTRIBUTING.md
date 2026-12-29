# Contribute a game or log format

The best starting point is a tiny, invented example that demonstrates both a known-good match and one case the reader must reject.

- For a game, add a bounded reader in `src/formats.js` and a display label in `src/core.js`. Identify the format from contents. Define one understandable progress measure and document when it can move backward.
- For logs, add one mapping in `src/logs.js`. Keep file-level success, scheduled tasks and batch completion distinct. Add a negative test for a similar phrase.
- Never treat a timestamp, a seed or a missing receipt as permission to overwrite anything.
- Keep the standalone reader offline and read-only. Desktop changes belong in `internal/vault`. Use temporary slots and test recovery before adding new write paths. Anonymous exports use an allow-list. Add a regression test proving that identifiers and file paths are absent.
- Run `npm test`, `npm run build`, `go test ./...` and `go vet ./...`. The optional `npm run test:ui` suite requires Playwright with Chromium.

Do not submit raw Steam logs, real saves, account IDs, personal paths, addresses or cloud credentials. Replace data with synthetic labels and timestamps. The generated demo files are intentionally incomplete. Never place them in a game directory.
