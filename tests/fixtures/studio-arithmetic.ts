import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import ts from 'typescript';

// Inspect the tiny arithmetic fixture before trusting a generated test suite.
// This narrow allowlist is for the fixture only, not a general JS sandbox.
export async function checkFixture(dir: string) {
  for (const file of ['sum.cjs', 'sum.test.cjs']) {
    const text = await readFile(join(dir, file), 'utf8');
    assert.ok(text.length < 7000);
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const inspect = (node: ts.Node) => {
      if (ts.isIdentifier(node)) {
        assert.match(node.text, /^(?:module|exports|require|assert|test|it|describe|strict|equal|strictEqual|deepStrictEqual|sum|a|b|x|y|add|left|right|actual|expected)$/);
      }
      if (ts.isCallExpression(node) && node.expression.getText(source) === 'require') {
        assert.equal(node.arguments.length, 1);
        const name = node.arguments[0];
        if (!ts.isStringLiteral(name)) throw Error('Dynamic import in arithmetic fixture');
        assert.ok(['node:test', 'node:assert/strict', 'node:assert', './sum.cjs'].includes(name.text));
      }
      if (ts.isElementAccessExpression(node) || ts.isNewExpression(node) || ts.isThisTypeNode(node) ||
        node.kind === ts.SyntaxKind.ImportKeyword || node.kind === ts.SyntaxKind.ThisKeyword || ts.isIterationStatement(node, false)) {
        throw Error('Unexpected operation in the arithmetic fixture');
      }
      ts.forEachChild(node, inspect);
    };
    inspect(source);
  }
  // Do not rely on model-written tests or a vote alone. Compare the result for
  // every allowed input pair with an independent reference implementation.
  const oracle = [
    "const sum = require('./sum.cjs')",
    'let cases = 0',
    'for (let a = -100; a <= 100; a++) for (let b = -100; b <= 100; b++) {',
    '  if (sum(a, b) !== a + b) throw Error("Unexpected sum at " + a + ", " + b)',
    '  cases++',
    '}',
    'console.log(cases)',
  ].join('\n');
  const checked = execFileSync(process.execPath, ['--permission', '--allow-fs-read=' + dir, '-e', oracle],
    { cwd: dir, encoding: 'utf8', timeout: 12000, windowsHide: true,
      env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH } });
  assert.equal(checked.trim(), '40401');
  console.log(JSON.stringify({ independentlyCheckedPairs: 40401 }));
}
