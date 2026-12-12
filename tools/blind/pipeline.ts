// Pass each finished profile straight to an available tester. The two stages limit different work.
export async function runProfiles<T>(
  profiles: T[],
  prepareAtOnce: number,
  testAtOnce: number,
  prepare: (profile: T) => Promise<void>,
  test: (profile: T) => Promise<void>
): Promise<void> {
  const stopped = new AbortController();
  function stage(size: number, work: (profile: T) => Promise<void>) {
    let active = 0;
    const waiting: (() => void)[] = [];
    return async (profile: T) => {
      if (active < size) active++;
      else await new Promise<void>((resolve) => waiting.push(resolve));
      try {
        if (!stopped.signal.aborted) await work(profile);
      } catch (error) {
        stopped.abort(error);
      } finally {
        const next = waiting.shift();
        if (next) next();
        else active--;
      }
    };
  }
  const setup = stage(prepareAtOnce, prepare);
  const browse = stage(testAtOnce, test);
  await Promise.all(
    profiles.map(async (profile) => {
      await setup(profile);
      await browse(profile);
    })
  );
  stopped.signal.throwIfAborted();
}
