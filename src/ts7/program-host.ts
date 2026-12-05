import { readFileSync } from 'fs';
import { normalizeSlashes } from '../util';
import type {
  NativeAPI,
  NativeCreateSnapshotParams,
  NativeDiagnostic,
  NativeProject,
  NativeSnapshot,
} from './native-api';
import { debug } from '../debug';

/**
 * Type checking on top of TypeScript 7's native compiler.
 *
 * TypeScript 7 does not have `createLanguageService` / `createIncrementalProgram`.
 * Instead the compiler keeps a *snapshot* of the world and hands back projects
 * with a `program` and a `checker`.  ts-node drives that the same way it drives
 * the LanguageService today: it asks for the diagnostics of the file it is about
 * to execute.
 *
 * A snapshot is created from a single synthetic project built out of ts-node's
 * own resolved compiler options and root file names.  That means the native
 * compiler never has to re-discover a tsconfig.json, and files that ts-node
 * pulls in dynamically (which may live outside the tsconfig's `include`) can be
 * added as root files as they appear.
 *
 * @internal
 */

/** Compiler options, in the JSON-ish form the native API accepts. */
export type NativeCompilerOptions = Record<string, unknown>;

export interface ProgramHostOptions {
  /** The still-open native API client. */
  api: NativeAPI;
  /** Compiler options as resolved by ts-node. */
  compilerOptions: NativeCompilerOptions;
  /** Root file names as resolved by ts-node. */
  rootFileNames: readonly string[];
}

export interface ProgramHost {
  /**
   * Runs `cb` against a project in which `fileName` holds `code`, and returns
   * its result.  This is the equivalent of the LanguageService asking for a
   * script snapshot: files that are not on disk (REPL input) and files whose
   * in-memory contents differ from disk are both supported.
   */
  withProject<T>(fileName: string, code: string, cb: (project: NativeProject) => T): T;
  /** Syntactic then semantic diagnostics for one file. */
  getDiagnostics(fileName: string, code: string): NativeDiagnostic[];
  /** Documentation and type of the expression at `position`. */
  getTypeInfo(fileName: string, code: string, position: number): { name: string; comment: string };
  /** Releases the snapshot.  The API client itself is owned by ts-node. */
  dispose(): void;
}

/**
 * Strips values the msgpack transport cannot carry (functions, `undefined`) and
 * keeps only JSON-compatible data, which is the shape `RawCompilerOptions`
 * expects.
 */
export function toNativeCompilerOptions(compilerOptions: Record<string, any>): NativeCompilerOptions {
  const result: NativeCompilerOptions = {};
  for (const key of Object.keys(compilerOptions)) {
    const value = compilerOptions[key];
    if (value === undefined) continue;
    if (typeof value === 'function') continue;
    result[key] = value;
  }
  return result;
}

/** @internal */
export function createProgramHost({ api, compilerOptions, rootFileNames }: ProgramHostOptions): ProgramHost {
  const options = toNativeCompilerOptions(compilerOptions);
  let rootFiles = rootFileNames.map(normalizeSlashes);
  let snapshot: NativeSnapshot | undefined;
  let project: NativeProject | undefined;
  /** Contents the current program is known to have loaded, by normalized path. */
  const contentsOnDisk = new Map<string, string | undefined>();

  return {
    withProject,
    getDiagnostics,
    getTypeInfo,
    dispose,
  };

  function dispose() {
    if (snapshot) {
      try {
        snapshot.dispose();
      } catch (error) {
        debug('error disposing TS 7 snapshot', error);
      }
      snapshot = undefined;
      project = undefined;
    }
  }

  function ensureProject(): NativeProject {
    if (snapshot && project) return project;
    const params: NativeCreateSnapshotParams = {
      createPrograms: [{ rootFiles, compilerOptions: options }],
    };
    debug(`creating a TS 7 snapshot with ${rootFiles.length} root files`);
    const created = api.createSnapshot(params);
    const projects = created.getProjects();
    if (!projects.length) {
      throw new Error('ts-node: the native TypeScript compiler created a snapshot without any project');
    }
    snapshot = created;
    project = projects[0];
    return project;
  }

  function registerRootFile(fileName: string) {
    if (rootFiles.includes(fileName)) return;
    debug(`adding root file to the TS 7 program: ${fileName}`);
    rootFiles = [...rootFiles, fileName];
    contentsOnDisk.delete(fileName);
    // Rebuild the synthetic project with the extra root file.  This is rare:
    // it only happens for files that ts-node loads but which the tsconfig's
    // `include` did not cover.
    const current = snapshot;
    if (!current || !project) {
      dispose();
      return;
    }
    snapshot = current.update({
      fileNotifications: { created: [fileName] },
      reconfigurePrograms: [{ id: project.id, rootFiles, compilerOptions: options }],
    });
    const projects = snapshot.getProjects();
    project = projects.length ? projects[0] : undefined;
    if (!project) snapshot = undefined;
  }

  /** Reads the file from disk, memoised, so we can tell whether `code` is stale. */
  function diskContents(fileName: string): string | undefined {
    if (!contentsOnDisk.has(fileName)) {
      let contents: string | undefined;
      try {
        contents = readFileSync(fileName, 'utf8');
      } catch {
        contents = undefined;
      }
      contentsOnDisk.set(fileName, contents);
    }
    return contentsOnDisk.get(fileName);
  }

  function withProject<T>(fileName: string, code: string, cb: (project: NativeProject) => T): T {
    const normalizedFileName = normalizeSlashes(fileName);
    registerRootFile(normalizedFileName);
    const current = ensureProject();

    const onDisk = diskContents(normalizedFileName);
    if (onDisk !== undefined && onDisk === code) {
      // Fast path: the program already sees exactly this content.
      return cb(current);
    }

    const baseSnapshot = snapshot;
    if (!baseSnapshot || typeof api.runWithTemporaryFileUpdate !== 'function') {
      // Older native API: no way to feed in-memory text.  Falling back to the
      // on-disk contents is the best we can do, and is correct for the common
      // case where ts-node compiled a file it just read from disk.
      return cb(current);
    }

    let result!: T;
    let called = false;
    api.runWithTemporaryFileUpdate(baseSnapshot, normalizedFileName, code, (updatedSnapshot) => {
      const projects = updatedSnapshot.getProjects();
      called = true;
      result = cb(projects.length ? projects[0] : current);
    });
    if (!called) return cb(current);
    return result;
  }

  function getDiagnostics(fileName: string, code: string): NativeDiagnostic[] {
    return withProject(fileName, code, (project) => {
      const normalizedFileName = normalizeSlashes(fileName);
      // Same order ts-node has always reported them in: type errors first,
      // then syntax errors from the parser.
      return [
        ...project.program.getSemanticDiagnostics(normalizedFileName),
        ...project.program.getSyntacticDiagnostics(normalizedFileName),
      ];
    });
  }

  function getTypeInfo(fileName: string, code: string, position: number): { name: string; comment: string } {
    const normalizedFileName = normalizeSlashes(fileName);
    return withProject(normalizedFileName, code, (project) => {
      const { checker } = project;
      const symbol = checker.getSymbolAtPosition(normalizedFileName, position);
      const type = symbol ? checker.getTypeOfSymbol(symbol) : checker.getTypeAtPosition(normalizedFileName, position);
      const name = type ? checker.typeToString(type) : '';
      let comment = '';
      if (symbol && typeof symbol.getDocumentationComment === 'function') {
        comment = symbol.getDocumentationComment(checker) ?? '';
      }
      return { name, comment };
    });
  }
}
