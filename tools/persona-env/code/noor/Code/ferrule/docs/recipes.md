# Recipes: retrying fetch

Three ways to retry `fetch` with ferrule. Each one stops when the caller aborts.

## 1. Retry server errors, not client errors

`fetch` only rejects on a network failure. Turn a 5xx into an error so ferrule retries it, and give up at once on a 4xx.

```ts
import { retry } from 'ferrule';

class HttpError extends Error {
  constructor(public status: number) {
    super(`HTTP ${status}`);
  }
}

const res = await retry(async () => {
  const res = await fetch(url);
  if (!res.ok) throw new HttpError(res.status);
  return res;
}, { shouldRetry: (e) => !(e instanceof HttpError && e.status < 500) });
```

## 2. A time limit on each attempt

`AbortSignal.timeout()` gives every attempt its own limit, so one hung request does not use up the whole retry.

```ts
const res = await retry(() => fetch(url, { signal: AbortSignal.timeout(5_000) }), {
  maxAttempts: 4,
});
```

## 3. A time limit on the whole retry

Pass one signal to ferrule and join it to each attempt's own limit with `AbortSignal.any()`. When the outer signal aborts, the wait ends at once and no new attempt starts.

```ts
const overall = AbortSignal.timeout(30_000);

const res = await retry(
  () => fetch(url, { signal: AbortSignal.any([overall, AbortSignal.timeout(5_000)]) }),
  { signal: overall, maxAttempts: 6 },
);
```

`AbortSignal.any()` needs Node 20.3 or later. In a browser, check the support table first.
