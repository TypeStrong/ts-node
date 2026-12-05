import { mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { EOL } from 'os';
import { normalizeSlashes } from '../util';

/**
 * A `ts.sys`-compatible filesystem implementation.
 *
 * TypeScript 7's native compiler does all of its own filesystem access inside
 * the native process, and its JavaScript API mirrors that: config parsing and
 * transpilation read from the host filesystem without asking the caller.  The
 * handful of ts-node code paths that still take a `System`-shaped object
 * (config discovery, diagnostic formatting hosts, the `extends` walker) need one
 * anyway, so we provide it here.
 *
 * @internal
 */

/** The subset of `ts.System` that ts-node actually uses. */
export interface Ts7System {
  args: string[];
  newLine: string;
  useCaseSensitiveFileNames: boolean;
  write(s: string): void;
  writeOutputIsTTY?(): boolean;
  readFile(path: string, encoding?: string): string | undefined;
  writeFile(path: string, data: string, writeByteOrderMark?: boolean): void;
  resolvePath(path: string): string;
  fileExists(path: string): boolean;
  directoryExists(path: string): boolean;
  createDirectory(path: string): void;
  getExecutingFilePath(): string;
  getCurrentDirectory(): string;
  getDirectories(path: string): string[];
  readDirectory(
    path: string,
    extensions?: readonly string[],
    exclude?: readonly string[],
    include?: readonly string[],
    depth?: number
  ): string[];
  getModifiedTime?(path: string): Date | undefined;
  realpath?(path: string): string;
  setTimeout?(callback: (...args: any[]) => void, ms: number, ...args: any[]): any;
  clearTimeout?(timeoutId: any): void;
  clearScreen?(): void;
  setBlocking?(): void;
  exit?(exitCode?: number): void;
}

/**
 * Whether the host filesystem is case-sensitive.
 *
 * TypeScript's own heuristic: POSIX filesystems are case-sensitive, Windows is
 * not, and macOS is case-insensitive by default.
 */
export function getUseCaseSensitiveFileNames() {
  return process.platform === 'linux' || process.platform === 'freebsd' || process.platform === 'openbsd';
}

/** @internal */
export function createSystem(cwd: string): Ts7System {
  const useCaseSensitiveFileNames = getUseCaseSensitiveFileNames();

  return {
    args: process.argv.slice(2),
    newLine: EOL,
    useCaseSensitiveFileNames,
    write: (s: string) => {
      process.stdout.write(s);
    },
    writeOutputIsTTY: () => Boolean(process.stdout.isTTY),
    readFile: (path: string) => {
      try {
        return readFileSync(path, 'utf8');
      } catch {
        return undefined;
      }
    },
    writeFile: (path: string, data: string) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, data, 'utf8');
    },
    resolvePath: (path: string) => normalizeSlashes(resolve(path)),
    fileExists: isFile,
    directoryExists: isDirectory,
    createDirectory: (path: string) => {
      mkdirSync(path, { recursive: true });
    },
    getExecutingFilePath: () => normalizeSlashes(process.argv[1] ?? ''),
    getCurrentDirectory: () => cwd,
    getDirectories: (path: string) => {
      try {
        return readdirSync(path).filter((entry) => isDirectory(join(path, entry)));
      } catch {
        return [];
      }
    },
    readDirectory: (path, extensions, exclude, include, depth) =>
      readDirectoryFiles(path, extensions, exclude, include, depth, useCaseSensitiveFileNames),
    getModifiedTime: (path: string) => {
      try {
        return statSync(path).mtime;
      } catch {
        return undefined;
      }
    },
    realpath: (path: string) => {
      try {
        return normalizeSlashes(realpathSync(path));
      } catch {
        return normalizeSlashes(resolve(path));
      }
    },
    setTimeout: (callback, ms, ...args) => setTimeout(callback, ms, ...args),
    clearTimeout: (timeoutId) => clearTimeout(timeoutId),
    clearScreen: () => {
      process.stdout.write('\u001b[2J\u001b[H');
    },
    exit: (exitCode?: number) => {
      process.exit(exitCode ?? 0);
    },
  };
}

function isFile(path: string) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path: string) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function listEntries(path: string) {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}

/**
 * Recursive directory walker with TypeScript's `readDirectory` semantics:
 * `include`/`exclude` are glob-ish patterns resolved against `path`, and only
 * files whose extension is listed in `extensions` are returned.
 *
 * The native compiler never calls into this: it enumerates directories itself.
 * ts-node only needs it for its own `extends` resolution, so a straightforward
 * implementation is enough.
 */
function readDirectoryFiles(
  path: string,
  extensions: readonly string[] | undefined,
  exclude: readonly string[] | undefined,
  include: readonly string[] | undefined,
  depth: number | undefined,
  useCaseSensitiveFileNames: boolean
): string[] {
  const basePath = normalizeSlashes(resolve(path));
  const result: string[] = [];
  const extensionSet = extensions ? new Set(extensions.map((ext) => ext.toLowerCase())) : undefined;
  const includeMatchers = (include ?? []).map((spec) => createGlobMatcher(spec, basePath, useCaseSensitiveFileNames));
  const excludeMatchers = (exclude ?? []).map((spec) => createGlobMatcher(spec, basePath, useCaseSensitiveFileNames));

  if (depth !== 0) walk(basePath, 1);

  return result;

  function walk(currentDir: string, currentDepth: number) {
    for (const entryName of listEntries(currentDir)) {
      const entryPath = normalizeSlashes(join(currentDir, entryName));
      if (isDirectory(entryPath)) {
        // Never descend into node_modules unless the caller asked for it:
        // matches TypeScript's default behaviour for `**`.
        if (entryName === 'node_modules' && !includeMatchers.length) continue;
        if (excludeMatchers.some((matcher) => matcher(entryPath, true))) continue;
        if (depth !== undefined && currentDepth >= depth) continue;
        walk(entryPath, currentDepth + 1);
        continue;
      }
      if (!isFile(entryPath)) continue;
      if (extensionSet) {
        const dotIndex = entryName.lastIndexOf('.');
        const extension = dotIndex < 0 ? '' : entryName.slice(dotIndex).toLowerCase();
        if (!extensionSet.has(extension)) continue;
      }
      if (excludeMatchers.some((matcher) => matcher(entryPath, false))) continue;
      if (includeMatchers.length && !includeMatchers.some((matcher) => matcher(entryPath, false))) continue;
      result.push(entryPath);
    }
  }
}

/**
 * Compile a TypeScript-style glob (`*`, `?`, `**`) into a predicate.
 *
 * Bare specifiers without a wildcard and without a file extension are treated
 * exactly like TypeScript treats them: `"src"` matches the directory and
 * everything below it.
 */
function createGlobMatcher(spec: string, basePath: string, useCaseSensitive: boolean) {
  const hasWildcard = /[*?]/.test(spec);
  let absolute = normalizeSlashes(resolve(basePath, spec));
  if (!hasWildcard && !/\.[^/.]+$/.test(absolute)) {
    absolute = `${absolute.replace(/\/+$/, '')}/**/*`;
  }
  const compiled = new RegExp(globToRegExp(absolute), useCaseSensitive ? '' : 'i');
  return (candidate: string, entryIsDirectory = false) => {
    const normalized = normalizeSlashes(candidate);
    return compiled.test(normalized) || (entryIsDirectory && compiled.test(`${normalized}/`));
  };
}

function globToRegExp(glob: string): string {
  let out = '^';
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i];
    if (char === '*') {
      if (glob[i + 1] === '*') {
        // `**` spans any number of directories; also swallow its trailing separator.
        i++;
        if (glob[i + 1] === '/') i++;
        out += '(?:[^/]*(?:/|$))*';
      } else {
        out += '[^/]*';
      }
    } else if (char === '?') {
      out += '[^/]';
    } else if ('\\^$.|+()[]{}'.includes(char)) {
      out += `\\${char}`;
    } else {
      out += char;
    }
  }
  return `${out}$`;
}
