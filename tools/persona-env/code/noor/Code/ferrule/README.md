# ferrule

Retry an async job with exponential backoff. Small, typed, no dependencies.

```ts
import { retry } from 'ferrule';

const order = await retry(() => fetchOrder(id), { baseMs: 200 });
```
Each failure waits twice as long as the one before: 200 ms, 400 ms, 800 ms, and so on, up to `maxDelayMs`.

## Options

- `baseMs`: the first wait. Default 100.
- `factor`: how much each wait grows. Default 2.
- `maxDelayMs`: the longest one wait may be. Default 30000.
- `shouldRetry(error)`: return false to give up at once on this error.
- `onRetry(error, attempt, delayMs)`: called after each failure, before the wait.

MIT licence. Issues and pull requests welcome.
