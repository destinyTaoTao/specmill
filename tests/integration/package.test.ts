import { describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const runFile = promisify(execFile);
const fixtureFiles = ['package.json', 'README.md', 'dist', 'dist-server', 'dist-cli', 'java/Surefire.java',
  'python/read_junit.py', 'python/check_assertions.py', 'python/specmill_unittest.py', 'python/specmill_mutate.py',
  'python/suggest_sources.py', 'python/suggest_mutations.py', 'scripts/verify-package.mjs'];

describe('local package verification (K17)', () => {
  it('ships the license text and version of each bundled React runtime', async () => {
    const notices = (await readFile(resolve('dist/THIRD-PARTY-NOTICES.md'), 'utf8')).replaceAll('\r\n', '\n');
    for (const dependency of ['react', 'react-dom', 'scheduler']) {
      const directory = resolve('node_modules', dependency);
      const info = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
      const section = notices.split(/^## /m).find(part => part.startsWith(dependency + ' - ' + info.version + ' (' + info.license + ')'));
      expect(section).toContain((await readFile(join(directory, 'LICENSE'), 'utf8')).replaceAll('\r\n', '\n').trim());
    }
  });

  it('reports a startup failure and cleans temporary data when the port is occupied', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'specmill-package-port-'));
    const tempRoot = await mkdtemp(join(tmpdir(), 'specmill-package-temp-'));
    const occupied = createServer();
    try {
      await mkdir(join(fixture, 'scripts'));
      for (const name of fixtureFiles) await cp(resolve(name), join(fixture, name), { recursive: true });
      await new Promise<void>((resolveListen, reject) => occupied.once('error', reject).listen(0, '127.0.0.1', resolveListen));
      const address = occupied.address();
      if (!address || typeof address === 'string') throw new Error('Missing TCP port');
      let failure: { code?: number; stdout?: string; killed?: boolean } | undefined;
      try { await runFile(process.execPath, [join(fixture, 'scripts/verify-package.mjs')], { timeout: 120000, env: { ...process.env, SPECMILL_VERIFY_PORT: String(address.port), TEMP: tempRoot, TMP: tempRoot } }); }
      catch (error) { failure = error as typeof failure; }
      expect(failure?.killed).not.toBe(true);
      expect(failure?.code).toBe(1);
      expect(failure?.stdout).toContain('验证失败：服务进程提前退出（EADDRINUSE）');
      expect((await readdir(tempRoot)).filter(name => name.startsWith('specmill-verify-'))).toEqual([]);
    } finally {
      if (occupied.listening) await new Promise<void>((resolveClose, reject) => occupied.close(error => error ? reject(error) : resolveClose()));
      await rm(fixture, { recursive: true, force: true });
      await rm(tempRoot, { recursive: true, force: true });
    }
  }, 150000);
  it('packs, installs into an isolated directory and completes the minimal loop from installed artifacts', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'specmill-package-fixture-'));
    try {
      await mkdir(join(fixture, 'scripts'));
      for (const name of fixtureFiles) {
        await cp(resolve(name), join(fixture, name), { recursive: true });
      }
      const packageJson = JSON.parse(await readFile(join(fixture, 'package.json'), 'utf8')) as { name: string; version: string };
      const existingArchive = join(fixture, `${packageJson.name}-${packageJson.version}.tgz`);
      await writeFile(existingArchive, 'existing user archive');
      const tempRoot = join(fixture, 'temp with spaces & symbols');
      await mkdir(tempRoot);
      const packageBefore = await readFile(join(fixture, 'package.json'), 'utf8');
      const { stdout, stderr } = await runFile(process.execPath, [join(fixture, 'scripts/verify-package.mjs'), '--out-dir', tempRoot], { timeout: 420000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, TEMP: tempRoot, TMP: tempRoot, TMPDIR: tempRoot, npm_execpath: undefined } });
      const retained = await readFile(join(tempRoot, `${packageJson.name}-${packageJson.version}.tgz`));
      expect(stdout).toContain('安装包 SHA-256：' + createHash('sha256').update(retained).digest('hex'));
      expect(stderr).not.toContain('DEP0190');
      expect(await readFile(join(fixture, 'package.json'), 'utf8')).toBe(packageBefore);
      await expect(readdir(join(fixture, 'node_modules'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readFile(existingArchive, 'utf8')).toBe('existing user archive');
      expect(stdout).toContain('内容检查通过');
      expect(stdout).toContain('前端依赖许可文本检查通过');
      expect(stdout).toContain('隔离安装完成');
      expect(stdout).toContain('安装产物启动成功');
      expect(stdout).toContain('HTTP 闭环通过');
      expect(stdout).toContain('安装产物项目摘要检查通过');
      expect(stdout).toContain('新版需求看板与跨 Agent 交接验证通过');
      expect(stdout).toContain('CLI 闭环通过');
      expect(stdout).toContain('CLI 目标候选工作区选择与查询通过');
      if (process.env.SPECMILL_TEST_PYTHON) {
        expect(stdout).toContain('安装包 Python 报告采集通过');
        expect(stdout).toContain('安装包 CLI 本机测试采集通过');
        expect(stdout).toContain('安装包影响分析与可选变异测试通过');
      }
      expect(stdout).toContain('静态页面从安装产物可访问');
      expect(stdout).toContain('安装包验证全部通过');
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  }, 450000);
});
