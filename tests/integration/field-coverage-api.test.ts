import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { buildApp } from '../../src/server/app.js';
import * as workspaceGit from '../../src/server/workspace/git.js';
import type { CoverageSnapshot } from '../../src/shared/field-coverage.js';

const port = 43229;
const host = '127.0.0.1:' + port;
const agentToken = 'd'.repeat(64);
const agent = { host, authorization: 'Bearer ' + agentToken };
const writer = { ...agent, 'x-specmill-writer-token': 'a'.repeat(64) };
const draft = { title: '引文', goal: '', scope: '', nonGoals: '', criteria: ['[test:quote] 引文位置'] };
const route = (id: string) => '/api/v1/changes/' + id + '/field-coverage';

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'specmill-field-coverage-'));
  const repo = join(root, 'repo');
  const options = { dataDir: join(root, 'data'), port, ownerToken: 'owner', agentToken };
  let app = await buildApp(options);
  onTestFinished(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
    { cwd: root, encoding: 'utf8', env: { ...env, GIT_CONFIG_GLOBAL: join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' } }).trim();
  git('init', '-q', repo);
  const file = 'quote.test.ts';
  const source = "it('[quote] quote', () => expect(hit.start).toBe(1));\n";
  await writeFile(join(repo, file), source);
  git('-C', repo, 'add', file);
  git('-C', repo, 'commit', '-qm', 'fixture');
  const commit = git('-C', repo, 'rev-parse', 'HEAD');
  const browser = { host, origin: 'http://' + host };
  const login = await app.inject({ method: 'POST', url: '/api/v1/session', headers: browser, payload: { token: options.ownerToken } });
  const owner = { ...browser, cookie: login.headers['set-cookie'] as string, 'x-specmill-request': '1' };
  async function write(url: string, payload: object, headers: Record<string, string> = owner, method: 'POST' | 'PATCH' = 'POST') {
    const response = await app.inject({ method, url, headers, payload });
    expect(response.statusCode, response.body).toBeLessThan(300);
    return response.json();
  }
  const project = '/api/v1/projects/' + (await write('/api/v1/projects', { requestId: 'project', name: '测试' })).resourceId;
  const bind = (workspaceId: string | null, expectedVersion: number | null) => write(project + '/workspaces', {
    requestId: 'bind-' + expectedVersion, expectedVersion, payload: { workspaceId, path: repo },
  });
  const { resourceId: workspaceId } = await bind(null, null);
  const create = async (requestId: string): Promise<string> =>
    (await write(project + '/changes', { requestId, expectedVersion: null, payload: draft })).resourceId;
  const changeId = await create('change');
  const start = async (expectedVersion: number, expectedBindingVersion: number) => {
    const session = await write('/api/v1/changes/' + changeId + '/writer-sessions', {
      requestId: 'start-' + expectedVersion, expectedVersion, payload: { workspaceId, expectedBindingVersion, toolLabel: 'test' },
    }, writer);
    return { writerSessionId: session.resourceId, generation: session.generation };
  };
  const grant = await start(1, 1);
  const coverage: CoverageSnapshot = {
    changeId, version: 2, workspaceId, bindingVersion: 1, commit, framework: 'vitest', passed: true,
    reportSha256: 'c'.repeat(64), tests: [{
      key: 'quote', result: 'passed', file, sha256: createHash('sha256').update(source).digest('hex'),
      inventory: { line: 1, complete: true, fields: [{ field: 'start', status: 'direct', line: 1 }] },
    }],
  };
  const publish = async (snapshot = coverage, auth = grant, headers: Record<string, string> = writer) =>
    app.inject({ method: 'POST', url: route(snapshot.changeId), headers, payload: { ...auth, coverage: snapshot } });
  const read = async (id = changeId) => {
    const response = await app.inject({ url: route(id), headers: agent });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    return response.json();
  };
  const restart = async () => { await app.close(); app = await buildApp(options); };
  const evictWithOtherChanges = async () => {
    // Keep the delayed writer live. Use a separate repository for the other changes.
    const path = join(root, 'second');
    git('init', '-q', path);
    git('-C', path, 'commit', '--allow-empty', '-qm', 'second');
    const commit = git('-C', path, 'rev-parse', 'HEAD');
    const other = '/api/v1/projects/' + (await write('/api/v1/projects', { requestId: 'project2', name: '其他变更' })).resourceId;
    const { resourceId: workspaceId } = await write(other + '/workspaces', {
      requestId: 'bind2', expectedVersion: null, payload: { workspaceId: null, path },
    });
    for (let i = 0; i < 8; i++) {
      const { resourceId: changeId } = await write(other + '/changes', {
        requestId: 'other-' + i, expectedVersion: null, payload: draft,
      });
      const session = await write('/api/v1/changes/' + changeId + '/writer-sessions', {
        requestId: 'start-other-' + i, expectedVersion: 1, payload: { workspaceId, expectedBindingVersion: 1, toolLabel: 'test' },
      }, writer);
      const auth = { writerSessionId: session.resourceId, generation: session.generation };
      const result = await publish({ ...coverage, changeId, workspaceId, commit, tests: [{ key: 'quote', result: 'passed' }] }, auth);
      expect(result.statusCode, result.body).toBe(200);
      await write('/api/v1/writer-sessions/' + session.resourceId + '/release', {
        requestId: 'release-other-' + i, expectedVersion: session.recordVersion, generation: session.generation,
      }, writer);
    }
  };
  return { owner, grant, coverage, read, publish, write, create, start, bind, restart, evictWithOtherChanges };
}

describe('draft field coverage API', () => {
  it('accepts specific warnings only on located uncertain checks and derives suggestions outside the cache', async () => {
    const { coverage, publish, read } = await setup();
    const row = coverage.tests[0];
    const inventory = row.inventory!;
    const field = { ...inventory.fields[0], status: 'unknown' as const, issue: 'self_comparison' as const };
    const snapshot = { ...coverage, tests: [{ ...row, inventory: { ...inventory, fields: [field] } }] };
    expect((await publish(snapshot)).statusCode).toBe(200);
    const bad = { ...field, status: 'direct' as const };
    expect((await publish({ ...coverage, tests: [{ ...row, inventory: { ...inventory, fields: [bad] } }] })).statusCode).toBe(422);
    expect(await read()).toEqual({ status: 'ready', coverage: snapshot });
  });
  it('requires an agent and a live writer grant for the exact change', async () => {
    const { owner, grant, coverage, read, publish, create, write } = await setup();
    const other = await create('other');
    // Match the version, workspace and test key to isolate authorization from stale input.
    await write('/api/v1/changes/' + other, { requestId: 'edit', expectedVersion: 1, payload: draft }, owner, 'PATCH');
    expect((await publish(coverage, grant, { host })).statusCode).toBe(401);
    expect((await publish(coverage, grant, owner)).statusCode).toBe(403);
    const wrong = await publish(coverage, grant, { ...writer, 'x-specmill-writer-token': 'f'.repeat(64) });
    expect(wrong.statusCode).toBe(403);
    expect(wrong.json().code).toBe('FORBIDDEN');
    for (const denied of [
      await publish(coverage, { ...grant, generation: grant.generation + 1 }),
      await publish({ ...coverage, changeId: other }),
    ]) {
      expect(denied.statusCode, denied.body).toBe(409);
      expect(denied.json().code).toBe('SESSION_EXPIRED');
    }
    expect((await publish({ ...coverage, workspaceId: 'other' })).json().code).toBe('WORKSPACE_CHANGED');
    expect(await read()).toEqual({ status: 'absent' });
    expect(await read(other)).toEqual({ status: 'absent' });
  });

  it('rejects malformed, unrelated or contradictory results without replacing a valid preview', async () => {
    const { coverage, publish, read } = await setup();
    expect((await publish()).json()).toEqual({ status: 'ready' });
    const [test] = coverage.tests;
    const inventory = test.inventory!;
    const malformed = await publish({ ...coverage, reportSha256: 'invalid' });
    expect(malformed.statusCode, malformed.body).toBe(400);
    for (const tests of [
      [test, test],
      [{ ...test, key: 'unrelated' }],
      [{ ...test, result: 'failed' as const }],
      [{ ...test, sha256: undefined }],
      [{ ...test, inventory: { ...inventory, line: undefined } }],
      [{ ...test, inventory: { ...inventory, line: 2 } }],
      [{ ...test, inventory: { ...inventory, fields: [...inventory.fields, ...inventory.fields] } }],
    ]) {
      const rejected = await publish({ ...coverage, tests });
      expect(rejected.statusCode, rejected.body).toBe(422);
      expect(rejected.json().code).toBe('INVALID_COVERAGE');
    }
    expect(await read()).toEqual({ status: 'ready', coverage });
  });

  it('allows localized Vitest basenames without accepting paths or changing Python module names', async () => {
    const { coverage, publish, read } = await setup();
    const source = (file: string): CoverageSnapshot => ({ ...coverage, tests: [{ ...coverage.tests[0], file }] });
    const localized = source('引文 ぼう ２.test.ts');
    const result = await publish(localized);
    expect(result.statusCode, result.body).toBe(200);
    expect(await read()).toEqual({ status: 'ready', coverage: localized });
    for (const invalid of ['目录/引文.ts', '目录\\引文.ts', 'a\u0000.ts', 'a\n.ts', 'a\t.ts',
      'a:b.ts', 'a*.ts', 'a?.ts', 'a".ts', 'a<.ts', 'a>.ts', 'a|.ts']) {
      expect((await publish(source(invalid))).statusCode).toBe(400);
    }
    expect((await publish(source('引文.txt'))).statusCode).toBe(422);
    expect((await publish({ ...source('引文 测试.py'), framework: 'junit' })).statusCode).toBe(422);
    expect(await read()).toEqual({ status: 'ready', coverage: localized });
  });

  it.each([false, true])('rejects an older success arriving after a newer failure (eviction: %s)', async evict => {
    const { coverage, publish, read, evictWithOtherChanges } = await setup();
    expect((await publish()).statusCode).toBe(200);
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const real = workspaceGit.gitHead;
    const spy = vi.spyOn(workspaceGit, 'gitHead').mockImplementationOnce(async path => {
      enter();
      await gate;
      return real(path);
    });
    const delayed = publish();
    const failed: CoverageSnapshot = {
      ...coverage, passed: false, reportSha256: 'e'.repeat(64), tests: [{ key: 'quote', result: 'failed' }],
    };
    try {
      await entered;
      expect((await publish(failed)).statusCode).toBe(200);
      expect(await read()).toEqual({ status: 'ready', coverage: failed });
      if (evict) {
        await evictWithOtherChanges();
        expect(await read()).toEqual({ status: 'absent' });
      }
    } finally {
      release();
      spy.mockRestore();
    }
    const stale = await delayed;
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().code).toBe('COVERAGE_STALE');
    expect(await read()).toEqual(evict ? { status: 'absent' } : { status: 'ready', coverage: failed });
  }, 30_000);

  it('invalidates on draft edits and rejects an old binding with a fresh change version and writer', async () => {
    const { owner, grant, coverage, read, publish, write, bind, start } = await setup();
    expect((await publish()).statusCode).toBe(200);
    const edited = await write('/api/v1/changes/' + coverage.changeId, {
      requestId: 'edit', expectedVersion: coverage.version, payload: { ...draft, title: '更新引文' },
    }, owner, 'PATCH');
    expect(await read()).toEqual({ status: 'stale' });
    expect((await publish()).json().code).toBe('COVERAGE_STALE');
    const released = await write('/api/v1/writer-sessions/' + grant.writerSessionId + '/release', {
      requestId: 'release', expectedVersion: edited.recordVersion, generation: grant.generation,
    }, writer);
    const rebound = await bind(coverage.workspaceId, coverage.bindingVersion);
    const next = await start(released.recordVersion, rebound.recordVersion);
    const current = { ...coverage, version: released.recordVersion + 1 };
    const stale = await publish(current, next);
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().code).toBe('COVERAGE_STALE');
    expect((await publish({ ...current, bindingVersion: rebound.recordVersion }, next)).statusCode).toBe(200);
  });

  it('drops the preview after restarting the service with the same workspace database', async () => {
    const { read, publish, restart } = await setup();
    expect((await publish()).statusCode).toBe(200);
    expect((await read()).status).toBe('ready');
    await restart();
    expect(await read()).toEqual({ status: 'absent' });
  });
});
