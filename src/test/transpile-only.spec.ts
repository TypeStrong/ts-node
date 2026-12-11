import { createExec } from './helpers/exec';
import { ctxTsNode, tsSupportsVerbatimModuleSyntax } from './helpers';
import { CMD_TS_NODE_WITH_PROJECT_FLAG } from './helpers/command-lines';
import { TEST_DIR } from './helpers/paths';
import { expect, context } from './testlib';

const test = context(ctxTsNode);

const exec = createExec({
  cwd: TEST_DIR,
});

test('should support transpile only mode', async () => {
  const r = await exec(`${CMD_TS_NODE_WITH_PROJECT_FLAG} --transpile-only -pe "x"`);
  if (r.err === null) {
    throw new Error('Command was expected to fail, but it succeeded.');
  }

  expect(r.err.message).toMatch('ReferenceError: x is not defined');
});

test('should throw error even in transpileOnly mode', async () => {
  const r = await exec(`${CMD_TS_NODE_WITH_PROJECT_FLAG} --transpile-only -pe "console."`);
  if (r.err === null) {
    throw new Error('Command was expected to fail, but it succeeded.');
  }

  expect(r.err.message).toMatch('error TS1003: Identifier expected');
});

test.suite('verbatimModuleSyntax w/transpileOnly should not raise configuration diagnostic', (test) => {
  test.if(tsSupportsVerbatimModuleSyntax);
  test('test', async (t) => {
    // Mixing verbatimModuleSyntax w/transpileOnly
    // https://github.com/TypeStrong/ts-node/issues/1971
    // We should *not* get:
    // "error TS5104: Option 'isolatedModules' is redundant and cannot be specified with option 'verbatimModuleSyntax'."
    const service = t.context.tsNodeUnderTest.create({
      transpileOnly: true,
      compilerOptions: { verbatimModuleSyntax: true },
    });
    service.compile('const foo: string = 123', 'module.ts');
  });
});

test('should skip type-checking when typeCheck is false (#2127)', async (t) => {
  const service = t.context.tsNodeUnderTest.create({
    skipProject: true,
    typeCheck: false,
  });
  expect(service.transpileOnly).toBe(true);
  expect(() => service.compile('const foo: string = 123;', 'module.ts')).not.toThrow();

  const overridden = t.context.tsNodeUnderTest.create({
    skipProject: true,
    transpileOnly: true,
    typeCheck: true,
  });
  expect(overridden.transpileOnly).toBe(false);
  expect(() => overridden.compile('const foo: string = 123;', 'module.ts')).toThrow(
    "Type 'number' is not assignable to type 'string'"
  );
});

test('should skip type-checking when TS_NODE_TYPE_CHECK=false (#2127)', async () => {
  const r = await exec(
    `${CMD_TS_NODE_WITH_PROJECT_FLAG} -e "const foo: string = 123 as any; const bar: string = 456;"`,
    {
      env: {
        ...process.env,
        TS_NODE_TYPE_CHECK: 'false',
      },
    }
  );
  expect(r.err).toBeNull();
});
