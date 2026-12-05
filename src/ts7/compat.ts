import { existsSync } from 'fs';
import { dirname, join, resolve } from 'path';
import type * as _ts from 'typescript';
import type { TSCommon, TSInternal } from '../ts-compiler-types';
import { attemptRequireWithV8CompileCache, normalizeSlashes } from '../util';
import { debug } from '../debug';
import { hasTranspileSupport, loadNativeModule } from './native-api';
import type { NativeAPI, NativeDiagnostic, NativeModule } from './native-api';
import { createProgramHost, toNativeCompilerOptions } from './program-host';
import type { ProgramHost } from './program-host';
import { createSystem } from './system';
import type { Ts7System } from './system';

/**
 * A `TSCommon`-shaped facade over TypeScript 7's native compiler.
 *
 * ts-node's internals are written against TypeScript 5's JavaScript API.  The
 * native compiler does not have that API, so rather than fork every call site we
 * build an adapter object that implements the parts of it ts-node needs:
 *
 * - `transpileModule()` -- an exact match for the classic signature, backed by
 *   the native transpiler.
 * - config parsing (`readConfigFile`, `parseJsonConfigFileContent`,
 *   `findConfigFile`) -- backed by the native parser, which also resolves
 *   `extends` and `include`/`exclude` globs.
 * - diagnostics formatting and the enum tables ts-node reads.
 * - `sys`, implemented directly on top of Node's `fs`.
 *
 * Anything that only makes sense for an in-process JavaScript compiler (a
 * LanguageService, a builder program, the parser) is deliberately absent: the
 * code paths that used them are replaced by {@link ProgramHost} in `index.ts`.
 *
 * @internal
 */

/** Brand used to detect the TypeScript 7 facade and reach its native pieces. */
export const TS7_SUPPORT = Symbol.for('ts-node.typescript7');

/**
 * Compiler options that only describe where a *project* emit writes its files.
 *
 * Single-file emit writes nothing: it returns text, and ts-node decides where
 * that goes.  The native compiler still validates these options against the
 * project it loads through `configFilePath`, where the `outDir` ts-node always
 * injects and a file below the project root produce
 *
 *     TS5011: The common source directory of 'tsconfig.json' is './nested'. The
 *     'rootDir' setting must be explicitly set to this or another path to adjust
 *     your output's file layout.
 *
 * Nothing that affects a single-file emit lives here, so they are dropped.
 */
const PROJECT_OUTPUT_OPTION_NAMES = ['outDir', 'outFile', 'declarationDir', 'tsBuildInfoFile'] as const;

export interface Ts7Support {
  /** The native API client.  Spawns the compiler process on first use. */
  getApi(): NativeAPI;
  /** The `typescript/sync` module namespace. */
  native: NativeModule;
  /** ts-node's filesystem implementation. */
  sys: Ts7System;
  /** Builds a type-checking host over ts-node's resolved project. */
  createProgramHost(compilerOptions: Record<string, any>, rootFileNames: readonly string[]): ProgramHost;
}

/** Minimal shape shared by TypeScript 7's `moduleKind`/`scriptTarget` tables. */
function withAliases<T extends Record<string, any>>(table: T, aliases: Record<string, any>): T {
  return Object.assign({}, table, aliases);
}

/**
 * TypeScript 7 replaced the in-process compiler with a native one, which means
 * building the facade is expensive: it starts the native compiler process.
 * `findAndReadConfig` loads the compiler twice (once to read the tsconfig, once
 * with the final compiler choice), so the facades are cached per compiler.
 */
const compilerCache = new Map<string, TSCommon>();

/**
 * Load TypeScript 7 and build the compatibility facade.
 *
 * @param compilerPath Resolved entrypoint of the user's `typescript` package.
 * @param resolveDir Directory used to resolve the native API subpath.
 */
export function createTypeScript7Compiler(compilerPath: string, resolveDir: string): TSCommon {
  // Normalise: config discovery hands us the same directory with different
  // separators before and after it finds a tsconfig.json, and we must not build
  // (or spawn) the native compiler twice for what is one project.
  const cacheKey = `${normalizeSlashes(compilerPath)}\0${normalizeSlashes(resolve(resolveDir))}`;
  const cached = compilerCache.get(cacheKey);
  if (cached) return cached;

  const versionModule = attemptRequireWithV8CompileCache(require, compilerPath);
  const version: string = versionModule.version;
  const { native } = loadNativeModule(compilerPath, resolveDir);

  // Fail fast, and with a message people can act on, if this version of the
  // native compiler has no JavaScript emit.  TypeScript 7.0 shipped without it.
  const api = new native.API();
  if (!hasTranspileSupport(api)) {
    try {
      api.close();
    } catch {
      // ignore
    }
    throw unsupportedEmitVersionError(version);
  }
  debug(`loaded native TypeScript ${version} compiler API`);
  // The compiler runs in a child process; make sure it cannot outlive us, and
  // release the project snapshots we opened before shutting it down.
  const programHosts: ProgramHost[] = [];
  process.on('exit', () => {
    for (const host of programHosts) {
      try {
        host.dispose();
      } catch {
        // ignore
      }
    }
    try {
      api.close();
    } catch {
      // ignore
    }
  });

  const sys = createSystem(process.cwd());

  function getApi(): NativeAPI {
    return api;
  }

  const systemEnums = {
    ModuleKind: (native.ModuleKind ?? {}) as typeof _ts.ModuleKind,
    // TypeScript 7 dropped ES3/ES5 emit; `ES5` is intentionally absent.
    ScriptTarget: (native.ScriptTarget ?? {}) as typeof _ts.ScriptTarget,
    JsxEmit: (native.JsxEmit ?? {}) as typeof _ts.JsxEmit,
    // `NodeJs` is TypeScript 5's historical alias for `Node10`.
    ModuleResolutionKind: withAliases(native.ModuleResolutionKind ?? {}, {
      NodeJs: native.ModuleResolutionKind?.Node10 ?? 2,
    }) as typeof _ts.ModuleResolutionKind,
    Extension: {
      Ts: '.ts',
      Tsx: '.tsx',
      Dts: '.d.ts',
      Js: '.js',
      Jsx: '.jsx',
      Json: '.json',
      Mjs: '.mjs',
      Mts: '.mts',
      Cjs: '.cjs',
      Cts: '.cts',
    } as typeof _ts.Extension,
    DiagnosticCategory: {
      Warning: 0,
      Error: 1,
      Suggestion: 2,
      Message: 3,
    } as typeof _ts.DiagnosticCategory,
  };

  const ts7: Ts7Support = {
    getApi,
    native,
    sys,
    createProgramHost: (compilerOptions, rootFileNames) => {
      const host = createProgramHost({ api: getApi(), compilerOptions, rootFileNames });
      programHosts.push(host);
      return host;
    },
  };

  const facade: Partial<TSCommon> & Record<string, any> = {
    version,
    sys: sys as unknown as _ts.System,
    ...systemEnums,

    transpileModule,
    parseJsonConfigFileContent,
    readConfigFile,
    findConfigFile,
    formatDiagnostics: native.formatDiagnostics as unknown as typeof _ts.formatDiagnostics,
    formatDiagnosticsWithColorAndContext:
      native.formatDiagnosticsWithColorAndContext as unknown as typeof _ts.formatDiagnosticsWithColorAndContext,
    flattenDiagnosticMessageText,
    convertToTSConfig,
    nodeModuleNameResolver,
    createCompilerDiagnostic,
    Diagnostics: {
      File_0_not_found: {
        code: 6053,
        category: 1,
        message: "File '{0}' not found.",
      },
    },
    displayPartsToString,
    createGetCanonicalFileName,
    getDefaultLibFilePath,
  };

  // Marker used by `index.ts` to take the native code paths.
  Object.defineProperty(facade, TS7_SUPPORT, { value: ts7, enumerable: false });

  // Make accidental use of the classic in-process API loud instead of a
  // confusing `undefined is not a function`.
  for (const member of [
    'createLanguageService',
    'createDocumentRegistry',
    'createIncrementalProgram',
    'createEmitAndSemanticDiagnosticsBuilderProgram',
    'createIncrementalCompilerHost',
    'getPreEmitDiagnostics',
    'createSourceFile',
    'createModuleResolutionCache',
    'resolveModuleName',
    'resolveModuleNameFromCache',
    'resolveTypeReferenceDirective',
    'ScriptSnapshot',
  ]) {
    Object.defineProperty(facade, member, {
      enumerable: false,
      get() {
        throw new Error(
          `ts-node: "${member}" is part of TypeScript's in-process compiler API, which ` +
            `typescript@${version} (the native compiler) does not provide. This is a bug in ts-node: ` +
            'please report it at https://github.com/TypeStrong/ts-node/issues'
        );
      },
    });
  }

  const built = facade as TSCommon;
  compilerCache.set(cacheKey, built);
  return built;

  function transpileModule(
    input: string,
    transpileOptions: {
      fileName?: string;
      compilerOptions?: _ts.CompilerOptions;
      reportDiagnostics?: boolean;
      transformers?: unknown;
    } = {}
  ): _ts.TranspileOutput {
    const { compilerOptions = {}, fileName = 'module.ts', reportDiagnostics } = transpileOptions;
    const options = toNativeCompilerOptions(compilerOptions as Record<string, any>);
    for (const optionName of PROJECT_OUTPUT_OPTION_NAMES) {
      delete options[optionName];
    }
    const result = getApi().transpileModule!(input, {
      fileName,
      compilerOptions: options,
      reportDiagnostics: reportDiagnostics !== false,
    });
    return {
      outputText: result.outputText,
      sourceMapText: result.sourceMapText,
      diagnostics: (result.diagnostics ?? []) as unknown as _ts.Diagnostic[],
    };
  }

  function parseJsonConfigFileContent(
    json: any,
    _host: _ts.ParseConfigHost,
    basePath: string,
    existingOptions?: _ts.CompilerOptions,
    configFileName?: string
  ): _ts.ParsedCommandLine {
    const parseJsonConfigFileContentImpl = getApi().parseJsonConfigFileContent!;
    const parsed = configFileName
      ? parseJsonConfigFileContentImpl(json ?? {}, { configFileName: normalizeSlashes(configFileName) })
      : parseJsonConfigFileContentImpl(json ?? {}, { configDirectory: normalizeSlashes(resolve(basePath ?? '')) });
    const options = existingOptions ? { ...parsed.options, ...existingOptions } : parsed.options;
    return {
      options,
      fileNames: parsed.fileNames,
      errors: parsed.errors as unknown as _ts.Diagnostic[],
      raw: parsed.raw,
      compileOnSave: parsed.compileOnSave,
      watchOptions: parsed.watchOptions,
      typeAcquisition: parsed.typeAcquisition,
      projectReferences: parsed.projectReferences,
    } as _ts.ParsedCommandLine;
  }

  function readConfigFile(
    configFileName: string,
    readFile?: (path: string) => string | undefined
  ): { config?: any; error?: _ts.Diagnostic } {
    const text = (readFile ?? sys.readFile)(configFileName);
    if (text === undefined) {
      return { error: fileNotFoundDiagnostic(configFileName) };
    }
    const parsed = getApi().parseConfigFileTextToJson!(normalizeSlashes(configFileName), text);
    if (parsed.error) return { error: parsed.error as unknown as _ts.Diagnostic };
    return { config: parsed.config };
  }

  function findConfigFile(
    searchPath: string,
    fileExists: (fileName: string) => boolean = sys.fileExists,
    configName = 'tsconfig.json'
  ): string | undefined {
    let current = resolve(searchPath);
    while (true) {
      const candidate = join(current, configName);
      if (fileExists(candidate)) return normalizeSlashes(candidate);
      const parent = dirname(current);
      if (parent === current) return undefined;
      current = parent;
    }
  }

  function flattenDiagnosticMessageText(
    message: string | _ts.DiagnosticMessageChain | undefined,
    newLine: string
  ): string {
    if (message === undefined || message === null) return '';
    if (typeof message === 'string') return message;
    const diagnostic = message as unknown as NativeDiagnostic;
    if (typeof diagnostic.text === 'string') return diagnostic.text;
    if (typeof native.flattenDiagnosticMessage === 'function') {
      try {
        return native.flattenDiagnosticMessage(diagnostic);
      } catch {
        // fall through
      }
    }
    // Reconstruct chains the classic API would have flattened.
    const chain = message as _ts.DiagnosticMessageChain;
    if (Array.isArray(chain.next) && chain.next.length) {
      return [chain.messageText, ...chain.next.map((next) => flattenDiagnosticMessageText(next, newLine))].join(
        newLine
      );
    }
    return String((chain as any).messageText ?? '');
  }

  function displayPartsToString(displayParts: _ts.SymbolDisplayPart[] | undefined): string {
    if (!displayParts) return '';
    return displayParts.map((part) => part.text).join('');
  }

  function getDefaultLibFilePath(): string {
    // TypeScript 7 ships its standard library inside the native binary, so there
    // is no path to report.  Nothing in ts-node's native code paths asks for it.
    return '';
  }

  function createGetCanonicalFileName(useCaseSensitiveFileNames: boolean): TSInternal.GetCanonicalFileName {
    return useCaseSensitiveFileNames ? (fileName: string) => fileName : (fileName: string) => fileName.toLowerCase();
  }

  function fileNotFoundDiagnostic(configFileName: string): _ts.Diagnostic {
    return createCompilerDiagnostic({ code: 5083, category: 1, message: "Cannot read file '{0}'." }, configFileName);
  }

  function createCompilerDiagnostic(
    message: { code: number; category: number; message: string },
    ...args: Array<string | number | undefined>
  ): _ts.Diagnostic {
    const text = message.message.replace(/\{(\d+)\}/g, (_, index: string) => String(args[Number(index)] ?? ''));
    return {
      code: message.code,
      category: message.category,
      text,
      pos: -1,
      end: -1,
      messageText: text,
    } as unknown as _ts.Diagnostic;
  }

  /**
   * Resolves a tsconfig `extends` specifier.
   *
   * ts-node's own `extends` walker needs this for bare specifiers such as
   * `@tsconfig/node20`.  TypeScript resolves config `extends` with Node's module
   * resolution, so we do the same and fall back to the conventional on-disk
   * layout for resolvers that cannot see a package's files.
   */
  function nodeModuleNameResolver(
    moduleName: string,
    containingFile: string,
    _compilerOptions?: _ts.CompilerOptions,
    _host?: _ts.ModuleResolutionHost,
    _cache?: unknown,
    _redirectedReference?: unknown,
    _conditionsOrIsConfigLookup?: unknown,
    _isConfigLookup?: unknown
  ): { resolvedModule?: { resolvedFileName: string; isExternalLibraryImport: boolean } } {
    const resolvedFileName = resolveConfigExtendsTarget(moduleName, dirname(containingFile));
    return resolvedFileName ? { resolvedModule: { resolvedFileName, isExternalLibraryImport: true } } : {};
  }

  function resolveConfigExtendsTarget(spec: string, fromDirectory: string): string | undefined {
    const attempt = (request: string) => {
      try {
        const resolved = require.resolve(request, { paths: [fromDirectory] });
        if (existsSync(resolved)) return normalizeSlashes(resolved);
      } catch {
        // keep trying
      }
      return undefined;
    };
    for (const request of [spec, `${spec}.json`, `${spec}/tsconfig.json`]) {
      const result = attempt(request);
      if (result) return result;
    }
    // Fall back to the on-disk node_modules layout, which is what TypeScript
    // itself consults first.
    for (const request of [join(spec, 'tsconfig.json'), `${spec}.json`]) {
      const candidate = join(fromDirectory, 'node_modules', request);
      if (existsSync(candidate)) return normalizeSlashes(candidate);
    }
    return undefined;
  }

  /**
   * Approximates TypeScript 5's `convertToTSConfig`, which only `--showConfig`
   * uses.  Enum-valued options are rendered by name so the output is readable.
   */
  function convertToTSConfig(config: _ts.ParsedCommandLine, configFileName: string) {
    return {
      compilerOptions: stringifyCompilerOptions(config.options),
      files: config.fileNames,
      include: (config as any).raw?.include,
      exclude: (config as any).raw?.exclude,
      references: config.projectReferences,
    };
  }

  function stringifyCompilerOptions(options: Record<string, any>): Record<string, unknown> {
    const enumTables: Record<string, Record<string, number>> = {
      module: native.ModuleKind,
      target: native.ScriptTarget,
      jsx: native.JsxEmit,
      moduleResolution: native.ModuleResolutionKind,
    };
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(options).sort()) {
      const value = options[key];
      if (value === undefined) continue;
      const table = enumTables[key];
      if (table && typeof value === 'number') {
        const name = Object.keys(table).find((member) => typeof table[member] === 'number' && table[member] === value);
        result[key] = name ?? value;
        continue;
      }
      result[key] = value;
    }
    return result;
  }
}

/** Error thrown when the installed TypeScript 7 has no JavaScript emit. */
export function unsupportedEmitVersionError(version: string): Error {
  return new Error(
    `ts-node: typescript@${version} cannot be used to execute TypeScript code.\n` +
      'TypeScript 7 moved the compiler into a native binary, and only exposed a JavaScript API ' +
      '(including single-file emit) in 7.1.  The 7.0 line has no way to turn TypeScript into ' +
      'JavaScript from JavaScript.\n\n' +
      'Options:\n' +
      '  - upgrade:   npm install --save-dev typescript@^7.1\n' +
      '  - stay on 5.x and use a fast transpiler: npm install --save-dev typescript@^5 && ts-node --swc\n' +
      '  - use a non-TypeScript transpiler with any TypeScript version: ts-node --transpiler <module>'
  );
}
