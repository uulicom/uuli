# Changelog

## 1.3.0

- Full jitter by default: importing `ferrule/jitter` turns it on. Thanks, Casey.
- Stop a retry with an `AbortSignal`: pass `signal`, and an abort ends the wait at once.
- The flaky timer test is fixed: the tests run on mock timers now.
- New: `docs/recipes.md`, three recipes for retrying `fetch`.

## 1.2.0

- Add jitter to the backoff (`ferrule/jitter`), and a `maxAttempts` option.
