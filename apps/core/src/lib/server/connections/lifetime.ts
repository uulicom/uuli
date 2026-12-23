// Quitting has a fixed deadline. Only the hub that opened the connections needs
// to close them. Loading the whole client SDK for the first time on exit can be slow.
type Lifetime = { shutdown?: () => Promise<void> };
const state = globalThis as typeof globalThis & { uuliConnectionLifetime?: Lifetime };
export const connectionLifetime: Lifetime = (state.uuliConnectionLifetime ??= {});
