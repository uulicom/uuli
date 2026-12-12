// Loaded with `node --import` (`onEvalClock` in clock.ts): when UULI_CLOCK holds a moment, the JS
// clock starts there and ticks on in real time (a still clock would stall anything that waits).
// Covers `new Date()`, `Date()` and `Date.now()`, so PGlite's `now()` too. Not dates built from a
// value, `performance.now()`, a test's own Date.now, or a child process that does not load it.
const at = process.env.UULI_CLOCK;
if (at) {
  const start = Date.parse(at);
  if (Number.isNaN(start)) throw new Error(`UULI_CLOCK is not a date: ${at}`);
  const Real = Date;
  const realNow = Real.now;
  const offset = start - realNow();
  const now = () => realNow() + offset;
  globalThis.Date = new Proxy(Real, {
    construct: (target, args, newTarget) =>
      Reflect.construct(target, args.length ? args : [now()], newTarget),
    apply: () => new Real(now()).toString(),
    // A test's own Date.now (`mock.method`) is read as set: shifting it again would put PGlite's
    // timers hours ahead and keep the process open after the tests pass.
    get: (target, key, receiver) =>
      key === 'now' && target.now === realNow ? now : Reflect.get(target, key, receiver)
  });
}
