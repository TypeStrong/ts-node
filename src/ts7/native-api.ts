import { createRequire } from 'module';
import { dirname, join } from 'path';
import { existsSync, readFileSync } from 'fs';

/**
 * Support for TypeScript 7's native (Go) compiler.
 *
 * TypeScript 7 is a from-scratch native port of the compiler.  Its npm package
 * does not expose the classic `ts.*` JavaScript API: the package entrypoint
 * (`typescript`) only reports the version, and the compiler itself talks to a
 * long-lived native process over an msgpack protocol.
 *
 * The JavaScript surface of that protocol lives behind the `typescript/sync`
 * subpath (TypeScript 7.1+; `typescript/unstable/sync` in 7.0 / nightlies).
 * It re-exposes the small, stable subset of the classic API that tools need:
 * `transpileModule()`, config parsing, diagnostics formatting, and the enums.
 *
 * The interfaces in this file describe exactly the subset of that API we
 * consume, so that the rest of ts-node can be written against them without
 * depending on TypeScript's own (unstable) type declarations for it.
 *
 * @internal
 */

/** A diagnostic as reported by the native compiler. */
export interface NativeDiagnostic {
  /** Absolute path of the file the diagnostic belongs to, if any. */
  fileName?: string;
  /** Start offset within the file, if any. */
  pos?: number;
  /** End offset within the file, if any. */
  end?: number;
  code: number;
  category: number;
  /** Flattened message text. The classic API calls this `messageText`. */
  text: string;
  sourceLines?: ReadonlyArray<{ line: number; text: string }>;
  startPosition?: { line: number; character: number };
  endPosition?: { line: number; character: number };
}

/** Options accepted by {@link NativeAPI.transpileModule}. */
export interface NativeTranspileOptions {
  /** Raw compiler options, in the same form a tsconfig.json uses. */
  compilerOptions?: Record<string, unknown>;
  fileName?: string;
  reportDiagnostics?: boolean;
}

/** Result of {@link NativeAPI.transpileModule}. */
export interface NativeTranspileOutput {
  outputText: string;
  diagnostics?: readonly NativeDiagnostic[] | undefined;
  sourceMapText?: string | undefined;
}

/** Result of the native config-file parsers. */
export interface NativeParsedCommandLine {
  fileNames: string[];
  options: Record<string, any>;
  raw?: any;
  errors: NativeDiagnostic[];
  compileOnSave?: any;
  watchOptions?: any;
  typeAcquisition?: any;
  projectReferences?: any;
}

/** Result of {@link NativeAPI.readConfigFile}. */
export interface NativeReadConfigFileResponse {
  config?: any;
  error?: NativeDiagnostic;
}

/** A program built from a snapshot's project. */
export interface NativeProgram {
  getSyntacticDiagnostics(file?: string): readonly NativeDiagnostic[];
  getSemanticDiagnostics(file?: string): readonly NativeDiagnostic[];
  getSuggestionDiagnostics(file?: string): readonly NativeDiagnostic[];
  getProgramDiagnostics(): readonly NativeDiagnostic[];
  getGlobalDiagnostics(): readonly NativeDiagnostic[];
  getConfigFileParsingDiagnostics(): readonly NativeDiagnostic[];
  getSourceFile(file: string): any;
  getSourceFileNames?(): readonly string[];
  isSourceFileFromExternalLibrary?(file: any): boolean;
}

/** The checker of a snapshot project. */
export interface NativeChecker {
  getTypeAtPosition(file: string, position: number): any;
  getSymbolAtPosition(file: string, position: number): any;
  getTypeOfSymbol(symbol: any): any;
  getDeclaredTypeOfSymbol(symbol: any): any;
  getSignaturesOfType(type: any, kind: number): readonly any[];
  typeToString(type: any, enclosingDeclaration?: any, flags?: number): string;
}

/** A project held by a snapshot. */
export interface NativeProject {
  id: string;
  configFileName: string;
  parsedCommandLine: { fileNames: string[]; options: Record<string, any> };
  program: NativeProgram;
  checker: NativeChecker;
}

/** Parameters accepted by {@link NativeAPI.createSnapshot}. */
export interface NativeCreateSnapshotParams {
  /**
   * Synthetic projects, built straight from root file names and compiler
   * options.  This is how ts-node gets a program without requiring a
   * tsconfig.json to exist, and without the native compiler re-parsing one.
   */
  createPrograms?: ReadonlyArray<{
    rootFiles: readonly string[] | null;
    compilerOptions: Record<string, unknown>;
  }>;
  /** Replaces the configuration of existing synthetic projects. */
  reconfigurePrograms?: ReadonlyArray<{
    id: string;
    rootFiles: readonly string[] | null;
    compilerOptions: Record<string, unknown>;
  }>;
  /** tsconfig.json files to open/load in the new snapshot. */
  openProjects?: readonly string[];
  /** Files to keep open for the API client. */
  openFiles?: readonly string[];
  /** Changes to files on the host filesystem. */
  fileNotifications?: {
    invalidateAll?: boolean;
    changed?: readonly string[];
    created?: readonly string[];
    deleted?: readonly string[];
  };
}

/** A snapshot of the compiler's view of the world. */
export interface NativeSnapshot {
  getProjects(): readonly NativeProject[];
  getProject(projectId: string): NativeProject | undefined;
  getDefaultProjectForFile(file: string): NativeProject | undefined;
  /** Creates a new snapshot derived from this one. */
  update(params: NativeCreateSnapshotParams): NativeSnapshot;
  dispose(): void;
  isDisposed?(): boolean;
}

/**
 * The subset of the native compiler's JavaScript API consumed by ts-node.
 */
export interface NativeAPI {
  /** **TypeScript 7.1+ only.** Transpiles a single file, like `ts.transpileModule`. */
  transpileModule?(input: string, options?: NativeTranspileOptions): NativeTranspileOutput;

  /** **TypeScript 7.1+ only.** Turns plain JSON into a `ParsedCommandLine`. */
  parseJsonConfigFileContent?(
    json: any,
    options: { configDirectory: string } | { configFileName: string }
  ): NativeParsedCommandLine;

  /** Reads and fully resolves a tsconfig.json, including `extends`. */
  parseConfigFile?(file: string): NativeParsedCommandLine;

  readConfigFile?(file: string): NativeReadConfigFileResponse;

  parseConfigFileTextToJson?(fileName: string, jsonText: string): NativeReadConfigFileResponse;

  createSnapshot(params?: NativeCreateSnapshotParams): NativeSnapshot;

  /**
   * Runs `cb` with a snapshot in which `file` has the given text.  This is how
   * ts-node type-checks code that is not (or not yet) on disk, e.g. REPL input.
   */
  runWithTemporaryFileUpdate?(
    baseSnapshot: NativeSnapshot,
    file: string,
    newText: string,
    cb: (snapshot: NativeSnapshot) => void
  ): void;

  getCurrentDirectory?(): string;
  getCanonicalFileName?(fileName: string): string;
  getNewLine?(): string;

  close(): void;
}

/** Formatting host accepted by the native diagnostic formatters. */
export interface NativeFormatDiagnosticsHost {
  getNewLine(): string;
  getCurrentDirectory(): string;
  getCanonicalFileName(fileName: string): string;
}

/** The module namespace of `typescript/sync`. */
export interface NativeModule {
  API: new (options?: any) => NativeAPI;
  ModuleKind: Record<string, any>;
  ScriptTarget: Record<string, any>;
  JsxEmit: Record<string, any>;
  ModuleResolutionKind: Record<string, any>;
  NewLineKind?: Record<string, any>;
  formatDiagnostics(diagnostics: readonly NativeDiagnostic[], host: NativeFormatDiagnosticsHost): string;
  formatDiagnosticsWithColorAndContext(
    diagnostics: readonly NativeDiagnostic[],
    host: NativeFormatDiagnosticsHost
  ): string;
  flattenDiagnosticMessage?(diagnostic: NativeDiagnostic): string;
}

/**
 * Subpath specifiers, newest first.  TypeScript 7.1 renamed the experimental
 * `unstable/*` subpaths to stable ones.
 */
const NATIVE_MODULE_SUBPATHS = ['typescript/sync', 'typescript/unstable/sync'] as const;

/**
 * Locate the root directory of the `typescript` package containing
 * `compilerPath`.
 *
 * `compilerPath` is the resolved entrypoint of the user's TypeScript, so we walk
 * upwards until we find the package manifest that declares it.  Walking (rather
 * than assuming `<pkg>/lib/<entrypoint>`) keeps this working for wrappers such
 * as `@typescript/native-preview` and for pnpm's symlinked layouts.
 */
export function findTypescriptPackageRoot(compilerPath: string): string | undefined {
  let dir = dirname(compilerPath);
  for (let depth = 0; depth < 8; depth++) {
    const packageJsonPath = join(dir, 'package.json');
    if (existsSync(packageJsonPath)) {
      try {
        const manifest = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
        if (manifest && typeof manifest.name === 'string' && manifest.name.startsWith('typescript')) {
          return dir;
        }
      } catch {
        // Unreadable manifest; keep walking.
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

/**
 * Load the native compiler's JavaScript API.
 *
 * Resolution order:
 * 1. the `typescript` package that owns `compilerPath`, using Node's package
 *    self-reference.  This is the correct source: `--compiler` may point at an
 *    aliased or nested copy that is not the one a project-relative lookup finds.
 * 2. relative to the project, via the package's `exports` map
 * 3. the package's known output files, for resolvers that cannot follow
 *    `exports` (some PnP/bundler setups)
 */
export function loadNativeModule(compilerPath: string, resolveDir: string): { native: NativeModule } {
  const attempted: string[] = [];
  const packageRoot = findTypescriptPackageRoot(compilerPath);
  const requireFromProject = createRequire(join(resolveDir, '__ts-node__.js'));

  for (const subpath of NATIVE_MODULE_SUBPATHS) {
    // 1. the package that owns the compiler
    if (packageRoot) {
      const requireFromPackage = createRequire(join(packageRoot, 'package.json'));
      const native = tryLoad(() => requireFromPackage(subpath), attempted);
      if (native) return { native };
    }

    // 2. project-relative, through the `exports` map
    const resolved = tryResolve(() => requireFromProject.resolve(subpath));
    if (resolved) {
      const native = tryLoad(() => requireFromProject(resolved), attempted);
      if (native) return { native };
    } else {
      attempted.push(`${subpath} (not resolvable from ${resolveDir})`);
    }
  }

  // 3. known on-disk locations
  if (packageRoot) {
    const distDir = join(packageRoot, 'dist', 'api');
    const candidates = [join(distDir, 'sync', 'api.js'), join(distDir, 'unstable', 'sync', 'api.js')];
    for (const candidate of candidates) {
      if (!existsSync(candidate)) continue;
      const native = tryLoad(() => require(candidate), attempted);
      if (native) return { native };
    }
  }

  throw new Error(
    'ts-node: this TypeScript version exposes its compiler through the native API, but ts-node could not load it.\n' +
      `Looked for: ${NATIVE_MODULE_SUBPATHS.join(', ')}\n` +
      `Resolved typescript package: ${packageRoot ?? '<unable to locate>'}\n` +
      `Tried:\n  - ${attempted.join('\n  - ')}\n` +
      'TypeScript 7 exposes its compiler API as an ES module, and ts-node loads it synchronously. ' +
      'That needs `require(esm)`, which node added in 20.19 and 22.12. ' +
      'Upgrade node.js to use TypeScript 7, or use TypeScript 5/6 instead.'
  );

  function tryLoad(load: () => any, failures: string[]): NativeModule | undefined {
    try {
      const mod = load();
      if (mod && typeof mod.API === 'function') return mod as NativeModule;
      failures.push('module loaded but does not export an "API" class');
      return undefined;
    } catch (error) {
      failures.push((error as Error).message);
      return undefined;
    }
  }
}

function tryResolve(resolve: () => string): string | undefined {
  try {
    return resolve();
  } catch {
    return undefined;
  }
}

/**
 * Whether the loaded native module is new enough to provide JavaScript emit.
 *
 * TypeScript 7.0 shipped the native API without any emit entrypoints, so it
 * cannot drive an on-the-fly runner like ts-node.  `transpileModule` landed in
 * 7.1.
 */
export function hasTranspileSupport(api: NativeAPI): boolean {
  return typeof api.transpileModule === 'function';
}
