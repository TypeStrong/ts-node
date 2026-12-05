/**
 * TypeScript 7 support.
 *
 * TypeScript 7 is the native (Go) compiler.  Its JavaScript entrypoint only
 * reports the version; the compiler itself is driven through a separate,
 * ESM-only module.  These tests exercise ts-node against that compiler:
 * `typescript-7` is installed as a devDependency alias so that the project's
 * primary TypeScript (the one ts-node itself is built with) is left alone.
 */

import { context } from './testlib';
import * as expect from 'expect';
import { join } from 'path';
import { BIN_PATH_JS, createExec, ctxTsNode, TEST_DIR } from './helpers';

/**
 * Resolve the `typescript-7` alias, or `undefined` when it is not usable here.
 * JavaScript emit only exists in the native API from TypeScript 7.1 onwards, and
 * that API is ESM-only, so the runtime also needs `require(esm)` (node 20.19+,
 * 22.12+) to load it synchronously.
 */
function findTypeScript7(): { version: string; compilerPath: string } | undefined {
  if (!(process as unknown as { features?: { require_module?: boolean } }).features?.require_module) {
    return undefined;
  }
  try {
    const compilerPath = require.resolve('typescript-7');
    const { version } = require('typescript-7') as { version: string };
    const [major, minor] = version.split('.').map((part) => parseInt(part, 10));
    if (major < 7 || (major === 7 && minor < 1)) return undefined;
    return { version, compilerPath };
  } catch {
    return undefined;
  }
}

const typescript7 = findTypeScript7();
const fixtureDir = join(TEST_DIR, 'typescript7');
/**
 * Spawn the packed ts-node through `node` explicitly: on Windows a quoted path
 * to a `.js` file is handed to the shell's file association, which silently
 * produces no output.
 */
const tsNodeCmd = `node "${BIN_PATH_JS}"`;

const test = context(ctxTsNode);

test.suite('typescript 7 (native compiler)', (test) => {
  test.if(typescript7 !== undefined);

  const exec = createExec({ cwd: fixtureDir });
  const compilerFlag = `--compiler "${typescript7?.compilerPath}"`;

  test('executes a program', async () => {
    const r = await exec(`${tsNodeCmd} ${compilerFlag} main.ts`);
    expect(r.err).toBe(null);
    expect(r.stdout).toBe('Hello, TypeScript 7!\n');
  });

  test('reports the native compiler version', async () => {
    const r = await exec(`${tsNodeCmd} ${compilerFlag} -vv`);
    expect(r.err).toBe(null);
    expect(r.stdout).toContain(`compiler v${typescript7!.version}`);
  });

  test('type-checks by default and reports diagnostics', async () => {
    const r = await exec(`${tsNodeCmd} ${compilerFlag} type-error.ts`);
    expect(r.err).not.toBe(null);
    expect(r.stderr).toContain('error TS2322');
    expect(r.stderr).toContain("Type 'number' is not assignable to type 'string'");
  });

  test('--transpile-only skips type checking', async () => {
    const r = await exec(`${tsNodeCmd} ${compilerFlag} --transpile-only type-error.ts`);
    expect(r.err).toBe(null);
    expect(r.stdout).toBe('42\n');
  });

  test('--transpile-only transpiles a project that pairs `module` with `nodenext` resolution', async () => {
    // ts-node forces CommonJS emit for a file node will load with `require()`,
    // which contradicts `moduleResolution: nodenext` unless the resolution mode
    // is dropped from the single-file emit: the native compiler reports TS5110.
    const r = await exec(
      `${tsNodeCmd} ${compilerFlag} --transpile-only --project nodenext/tsconfig.json nodenext/main.ts`
    );
    expect(r.err).toBe(null);
    expect(r.stdout).toBe('Hello, TypeScript 7 nodenext!\n');
  });

  test('--transpile-only transpiles a file below the project root', async () => {
    // ts-node always injects `outDir`, and the native compiler validated it
    // against the project's file list, reporting TS5011 for a file that does not
    // sit at the root of the tsconfig's include.
    const r = await exec(
      `${tsNodeCmd} ${compilerFlag} --transpile-only --project emit/tsconfig.json emit/nested/deep.ts`
    );
    expect(r.err).toBe(null);
    expect(r.stdout).toBe('Hello, TypeScript 7 nested!\n');
  });

  test('--compiler-host is accepted', async () => {
    // It only chooses between TypeScript's two in-process program
    // implementations, so with the native compiler it is a no-op.
    const r = await exec(`${tsNodeCmd} ${compilerFlag} --compiler-host main.ts`);
    expect(r.err).toBe(null);
    expect(r.stdout).toBe('Hello, TypeScript 7!\n');
  });

  test('custom transformers are rejected with an actionable error', async (t) => {
    const tsNode = t.context.tsNodeUnderTest;
    let error: Error | undefined;
    try {
      tsNode.create({
        compiler: typescript7!.compilerPath,
        project: fixtureDir,
        transformers: { before: [] },
      });
    } catch (e) {
      error = e as Error;
    }
    expect(error).toBeDefined();
    expect(error!.message).toContain("The 'transformers' option is not supported");
    // Points at something the reader can actually do.
    expect(error!.message).toContain('ts-patch');
  });

  test('--showConfig renders the resolved configuration', async () => {
    const r = await exec(`${tsNodeCmd} ${compilerFlag} --showConfig`);
    expect(r.err).toBe(null);
    const config = JSON.parse(r.stdout);
    expect(config.compilerOptions.target).toBe('ES2022');
    expect(config.compilerOptions.module).toBe('CommonJS');
    expect(config.files).toContain(join(fixtureDir, 'main.ts').replace(/\\/g, '/'));
  });

  test('the esm loader works with the native compiler', async (t) => {
    const esmExec = createExec({ cwd: join(fixtureDir, 'esm') });
    // ts-node's ESM loader is independent of the compiler, so establish that it
    // works here at all before blaming the native compiler for a failure.
    const withoutNativeCompiler = await esmExec(`${tsNodeCmd} --esm main.ts`);
    if (withoutNativeCompiler.err !== null) {
      t.log(`skipping: ts-node's esm loader does not work on node ${process.version}`);
      t.pass();
      return;
    }
    const r = await esmExec(`${tsNodeCmd} ${compilerFlag} --esm main.ts`);
    expect(r.err).toBe(null);
    expect(r.stdout).toBe('Hello, TypeScript 7 ESM!\n');
  });
});
