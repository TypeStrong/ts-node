// Misc regression tests go here if they do not have a better home

import * as exp from 'expect';
import * as fs from 'fs';
import * as os from 'os';
import { join } from 'path';
import * as rimraf from 'rimraf';
import { pathToFileURL } from 'url';
import type { CreateOptions } from '..';
import { createExec, createExecTester } from './helpers/exec';
import { CMD_TS_NODE_WITHOUT_PROJECT_FLAG, ctxTsNode, DIST_DIR, TEST_DIR, tsSupportsMtsCtsExtensions } from './helpers';
import { context, ExecutionContext, expect } from './testlib';

const test = context(ctxTsNode);
const exec = createExecTester({
  exec: createExec({
    cwd: TEST_DIR,
  }),
});

test('#2076 regression test', async () => {
  const r = await exec({
    exec: createExec({
      cwd: join(TEST_DIR, '2076'),
    }),
    cmd: `${CMD_TS_NODE_WITHOUT_PROJECT_FLAG} --showConfig`,
  });

  exp(r.err).toBeNull();
});

test('#1488 regression test', async () => {
  // Scenario that caused the bug:
  // `allowJs` turned on
  // `skipIgnore` turned on so that ts-node tries to compile itself (not ideal but theoretically we should be ok with this)
  // Attempt to `require()` a `.js` file
  // `assertScriptCanLoadAsCJS` is triggered within `require()`
  // `./package.json` needs to be fetched into cache via `assertScriptCanLoadAsCJS` which caused a recursive `require()` call
  // Circular dependency warning is emitted by node

  const r = await exec({
    exec: createExec({
      cwd: join(TEST_DIR, '1488'),
    }),
    cmd: `${CMD_TS_NODE_WITHOUT_PROJECT_FLAG} ./index.js`,
  });

  exp(r.err).toBeNull();

  // Assert that we do *not* get `Warning: Accessing non-existent property 'getOptionValue' of module exports inside circular dependency`
  exp(r.stdout).toBe('foo\n'); // prove that it ran
  exp(r.stderr).toBe(''); // prove that no warnings
});

test.suite('issue #1098', (test) => {
  function testAllowedExtensions(
    t: ExecutionContext<ctxTsNode.Ctx>,
    compilerOptions: CreateOptions['compilerOptions'],
    allowed: string[]
  ) {
    const disallowed = allExtensions.filter((ext) => !allowed.includes(ext));
    const { ignored } = t.context.tsNodeUnderTest.create({
      compilerOptions,
      skipProject: true,
    });
    for (const ext of allowed) {
      t.log(`Testing that ${ext} files are allowed`);
      expect(ignored(join(DIST_DIR, `index${ext}`))).toBe(false);
    }
    for (const ext of disallowed) {
      t.log(`Testing that ${ext} files are ignored`);
      expect(ignored(join(DIST_DIR, `index${ext}`))).toBe(true);
    }
  }

  const allExtensions = [
    '.ts',
    '.js',
    '.d.ts',
    '.mts',
    '.cts',
    '.d.mts',
    '.d.cts',
    '.mjs',
    '.cjs',
    '.tsx',
    '.jsx',
    '.xyz',
    '',
  ];
  const mtsCts = tsSupportsMtsCtsExtensions ? ['.mts', '.cts', '.d.mts', '.d.cts'] : [];
  const mjsCjs = tsSupportsMtsCtsExtensions ? ['.mjs', '.cjs'] : [];

  test('correctly filters file extensions from the compiler when allowJs=false and jsx=false', (t) => {
    testAllowedExtensions(t, {}, ['.ts', '.d.ts', ...mtsCts]);
  });
  test('correctly filters file extensions from the compiler when allowJs=true and jsx=false', (t) => {
    testAllowedExtensions(t, { allowJs: true }, ['.ts', '.js', '.d.ts', ...mtsCts, ...mjsCjs]);
  });
  test('correctly filters file extensions from the compiler when allowJs=false and jsx=true', (t) => {
    testAllowedExtensions(t, { allowJs: false, jsx: 'preserve' }, ['.ts', '.tsx', '.d.ts', ...mtsCts]);
  });
  test('correctly filters file extensions from the compiler when allowJs=true and jsx=true', (t) => {
    testAllowedExtensions(t, { allowJs: true, jsx: 'preserve' }, [
      '.ts',
      '.tsx',
      '.js',
      '.jsx',
      '.d.ts',
      ...mtsCts,
      ...mjsCjs,
    ]);
  });
});

test('#1934 regression test: ESM resolver supports wildcard pattern trailers in exports and imports', (t) => {
  const tmpDir = fs.mkdtempSync(join(os.tmpdir(), 'ts-node-1934-'));
  t.teardown(() => rimraf.sync(tmpDir));

  fs.mkdirSync(join(tmpDir, 'src/internal'), { recursive: true });
  fs.mkdirSync(join(tmpDir, 'node_modules/wildcard-pkg/dist/nested'), { recursive: true });
  fs.mkdirSync(join(tmpDir, 'node_modules/wildcard-pkg/subdist'), { recursive: true });
  fs.mkdirSync(join(tmpDir, 'node_modules/wildcard-pkg/fallback'), { recursive: true });

  fs.writeFileSync(
    join(tmpDir, 'package.json'),
    JSON.stringify({
      name: 'consumer',
      type: 'module',
      imports: {
        '#internal/*.js': './src/internal/*.js',
      },
    })
  );
  fs.writeFileSync(join(tmpDir, 'src/entry.ts'), 'export {};\n');
  fs.writeFileSync(join(tmpDir, 'src/internal/util.ts'), 'export const util = 1;\n');

  fs.writeFileSync(
    join(tmpDir, 'node_modules/wildcard-pkg/package.json'),
    JSON.stringify({
      name: 'wildcard-pkg',
      type: 'module',
      exports: {
        './*': './fallback/*',
        './*.js': './dist/*.js',
        './sub/*.js': './subdist/*.js',
      },
    })
  );
  fs.writeFileSync(join(tmpDir, 'node_modules/wildcard-pkg/dist/foo.js'), 'export const foo = 1;\n');
  fs.writeFileSync(join(tmpDir, 'node_modules/wildcard-pkg/dist/nested/bar.js'), 'export const bar = 2;\n');
  fs.writeFileSync(join(tmpDir, 'node_modules/wildcard-pkg/subdist/baz.js'), 'export const baz = 3;\n');
  fs.writeFileSync(join(tmpDir, 'node_modules/wildcard-pkg/fallback/raw.txt'), 'raw\n');

  fs.mkdirSync(join(tmpDir, 'node_modules/strict-pkg/dist'), { recursive: true });
  fs.writeFileSync(
    join(tmpDir, 'node_modules/strict-pkg/package.json'),
    JSON.stringify({
      name: 'strict-pkg',
      type: 'module',
      exports: {
        './*.js': './dist/*.js',
      },
    })
  );
  fs.writeFileSync(join(tmpDir, 'node_modules/strict-pkg/dist/foo.js'), 'export const foo = 1;\n');

  const service = t.context.tsNodeUnderTest.create({
    skipProject: true,
    cwd: tmpDir,
  });
  const resolver = service.getNodeEsmResolver();
  const parentURL = pathToFileURL(join(tmpDir, 'src/entry.ts')).href;

  // Pattern with extension trailer beats shorter './*'
  const resolvedFoo = resolver.defaultResolve('wildcard-pkg/foo.js', { parentURL }, undefined as any);
  expect(resolvedFoo.url).toBe(pathToFileURL(join(tmpDir, 'node_modules/wildcard-pkg/dist/foo.js')).href);

  // Nested subpath with pattern trailer
  const resolvedBar = resolver.defaultResolve('wildcard-pkg/nested/bar.js', { parentURL }, undefined as any);
  expect(resolvedBar.url).toBe(pathToFileURL(join(tmpDir, 'node_modules/wildcard-pkg/dist/nested/bar.js')).href);

  // More specific prefix './sub/*.js' beats './*.js'
  const resolvedBaz = resolver.defaultResolve('wildcard-pkg/sub/baz.js', { parentURL }, undefined as any);
  expect(resolvedBaz.url).toBe(pathToFileURL(join(tmpDir, 'node_modules/wildcard-pkg/subdist/baz.js')).href);

  // Non-matching extension falls back to './*'
  const resolvedFallback = resolver.defaultResolve('wildcard-pkg/raw.txt', { parentURL }, undefined as any);
  expect(resolvedFallback.url).toBe(pathToFileURL(join(tmpDir, 'node_modules/wildcard-pkg/fallback/raw.txt')).href);

  // Matching extension succeeds when only './*.js' is exported
  const resolvedStrictFoo = resolver.defaultResolve('strict-pkg/foo.js', { parentURL }, undefined as any);
  expect(resolvedStrictFoo.url).toBe(pathToFileURL(join(tmpDir, 'node_modules/strict-pkg/dist/foo.js')).href);

  // Non-matching extension throws ERR_PACKAGE_PATH_NOT_EXPORTED when only './*.js' is exported
  expect(() => resolver.defaultResolve('strict-pkg/foo.mjs', { parentURL }, undefined as any)).toThrow(
    'ERR_PACKAGE_PATH_NOT_EXPORTED'
  );

  // Subpath imports with wildcard pattern trailer
  const resolvedInternal = resolver.defaultResolve('#internal/util.js', { parentURL }, undefined as any);
  expect(resolvedInternal.url).toBe(pathToFileURL(join(tmpDir, 'src/internal/util.ts')).href);
});
