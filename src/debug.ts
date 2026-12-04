import { yn } from './util';

/**
 * Debug logging, enabled with the `TS_NODE_DEBUG` environment variable.
 *
 * This lives in its own module so that low-level helpers (the TypeScript 7
 * compatibility layer in particular) can log without importing `index.ts`,
 * which would create a require cycle.
 *
 * Not marked `@internal`: `index.ts` re-exports it, and a stripped declaration
 * would leave the published `index.d.ts` importing a member that does not
 * exist.
 */
const shouldDebug = yn(process.env.TS_NODE_DEBUG);

export const debug = shouldDebug
  ? (...args: any) => console.log(`[ts-node ${new Date().toISOString()}]`, ...args)
  : () => undefined;

/** @internal */
export const debugFn = shouldDebug
  ? <T, U>(key: string, fn: (arg: T) => U) => {
      let i = 0;
      return (x: T) => {
        debug(key, x, ++i);
        return fn(x);
      };
    }
  : <T, U>(_: string, fn: (arg: T) => U) => fn;
