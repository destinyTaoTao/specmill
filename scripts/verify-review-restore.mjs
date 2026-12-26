#!/usr/bin/env node
// Check an exported, frozen review in a disposable workbench. Never open the source database
// or accept a change here. --preflight exercises the pending phase on a separate restore.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const check = (condition, message) => { if (!condition) throw new Error(message); };
const same = (actual, expected, message) => check(isDeepStrictEqual(actual, expected), message);
const currentPass = item => item.formal && item.healthy && item.matchesCycle && item.matchesBaseline && item.matchesTarget;

async function verify() {
  const [archive, change, commit, workspace, option, ...extra] = process.argv.slice(2);
  check(archive && change && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(commit) && workspace &&
    (option === undefined || option === '--preflight') && !extra.length,
    '用法 node scripts/verify-review-restore.mjs <恢复包.zip> <变更ID> <冻结提交> <Git目录> [--preflight]');
  const pending = option === '--preflight';
  const source = resolve(workspace);
  const root = resolve(process.env.SPECMILL_TEST_PACKAGE_DIR ?? join(dirname(fileURLToPath(import.meta.url)), '..'));
  const server = name => import(pathToFileURL(join(root, 'dist-server/server', name)).href);
  const { buildApp } = await server('app.js');
  const { identifyWorkspace, containsCommits } = await server('workspace/git.js');
  const { parseZip } = await server('recovery/zip.js');
  const entries = bytes => parseZip(bytes, name => name === 'records.json' || name === 'manifest.json' || /^attachments\/[0-9a-f]{64}$/.test(name));
  const info = await stat(archive);
  check(info.isFile() && info.size <= 64 * 1024 * 1024, '恢复包必须是 64 MiB 以内的文件。');
  const bytes = await readFile(archive);
  const dir = await mkdtemp(join(tmpdir(), 'specmill-verify-review-'));
  const port = 43486;
  const host = '127.0.0.1:' + port;
  const headers = { host, origin: 'http://' + host, 'x-specmill-request': '1' };
  const token = randomBytes(32).toString('hex');
  let app;
  // No listener. The service performs its normal authentication, package validation and capacity checks.
  async function request(path, body, status = 200, raw = false) {
    const response = await app.inject({ url: '/api/v1' + path, method: body === undefined ? 'GET' : 'POST',
      headers: Buffer.isBuffer(body) ? { ...headers, 'content-type': 'application/octet-stream' } : headers, payload: body });
    check(response.statusCode === status, '复验接口 ' + path.split('?')[0] + ' 返回 ' + response.statusCode);
    return raw ? response : response.json();
  }
  try {
    app = await buildApp({ port, dataDir: dir, ownerToken: token, agentToken: randomBytes(32).toString('hex') });
    const login = await request('/session', { token }, 200, true);
    headers.cookie = login.headers['set-cookie'].split(';')[0];
    const id = randomUUID();
    const receipt = await request('/restore?requestId=' + id, bytes, 201);
    check(receipt.sourceBindingRequired, '恢复后未要求绑定源码。');
    same(await request('/restores/' + id), receipt, '回执不能恢复。');
    same(await request('/restore?requestId=' + id, bytes, 201), receipt, '同一请求重放结果变化。');
    const project = '/projects/' + encodeURIComponent(receipt.restoredProjectId);
    const path = '/changes/' + encodeURIComponent(change) + '/review';
    const review = await request(path);
    const { phase, target } = review.context;
    check(target?.commitSha === commit && target.status === 'confirmed', '目标提交不一致或尚未确认。');
    check(phase === (pending ? 'Reviewing' : 'Accepted'), pending ? '变更不在待审阅阶段。' : '尚未完成最终验收。');
    check(review.criteria.length > 0 && !review.criteria.some(row => row.blockingFailures.length), '仍有阻塞失败或没有验收条件。');
    if (!pending) check(review.accepted && !review.gate.gaps.length && review.criteria.every(row =>
      row.decision?.valid && row.decision.result === 'passed' && row.decision.evidenceIds.length &&
      row.decision.evidenceIds.every(id => row.evidence.some(item => item.id === id && currentPass(item)))),
    '未能核对全部条件在当前冻结提交上的直接通过证据，需人工检查复用、豁免及缺口。');

    // Before rebinding, the only semantic differences allowed in the exported data are
    // dropping the machine-local repository binding and interrupting active writers.
    const before = entries(bytes);
    const original = JSON.parse(before.get('records.json').toString());
    const op = await request(project + '/exports', { requestId: randomUUID() }, 201);
    const result = await request('/exports/' + op.resourceId);
    check(result.status === 'ready', '恢复后无法再次导出。');
    const download = await request('/exports/' + op.resourceId + '/download', undefined, 200, true);
    check(sha(download.rawPayload) === result.sha256 && download.rawPayload.length === result.size, '二次导出摘要或长度不一致。');
    const after = entries(download.rawPayload);
    const restored = JSON.parse(after.get('records.json').toString());
    same([...after.keys()].sort(), [...before.keys()].sort(), '附件清单发生变化。');
    same(restored, { ...original, repository: null,
      writerSessions: original.writerSessions.map(row => row.status === 'active' ? { ...row, status: 'interrupted' } : row) },
    '恢复后记录变化，请检查目标、决定、交接和证据。');
    for (const attachment of original.attachments) {
      const name = 'attachments/' + attachment.sha256;
      const body = await request('/attachments/' + encodeURIComponent(attachment.id), undefined, 200, true);
      check(body.rawPayload.equals(before.get(name)) && body.rawPayload.equals(after.get(name)) &&
        sha(body.rawPayload) === attachment.sha256, '附件下载或二次导出内容不一致。');
    }

    const snapshots = original.handoffSnapshots.filter(row => row.change_id === change);
    if (!pending) check(snapshots.some(row => row.phase === 'Accepted' && row.cycle === review.context.cycle &&
      row.version === review.snapshot.version), '缺少对应版本的最终完成快照。');
    for (const row of snapshots) {
      const url = '/handoffs/' + encodeURIComponent(row.id);
      same(await request(url), JSON.parse(row.content_json), '交接快照内容已变化。');
      const rendered = await request(url + '/render');
      check(sha(Buffer.from(rendered.markdown)) === rendered.sha256, '交接正文摘要不符。');
    }
    const workspaces = project + '/workspaces';
    const binding = async () => (await request(workspaces)).workspaces.find(row => row.id === target.workspaceId);
    const prior = await binding();
    check(prior?.needsBinding, '原工作目录未失效。');
    // Never run anything from the archive or follow a source path recorded by a different machine.
    const repo = await identifyWorkspace(source);
    check(await containsCommits(repo.path, repo.commonDir, [commit]), '所选 Git 仓库中缺少冻结提交。');
    await request(workspaces, { requestId: randomUUID(), expectedVersion: prior.version,
      payload: { workspaceId: prior.id, path: source } });
    const rebound = await binding();
    check(!rebound.needsBinding && rebound.version === prior.version + 1, '工作区重绑错误。');
    same(await request(path), review, '重新绑定改变了验收状态。');

    if (pending) {
      // Preview only in the disposable restore, with one deliberately missing selection first.
      const selections = review.criteria.filter(row => !row.decision?.valid).map(row => {
        const pass = row.evidence.find(currentPass);
        check(pass, '存在需要补测的条件。');
        return { criterionId: row.criterionId, evidenceIds: [pass.id], mode: 'new' };
      });
      const preview = choices => request(path + '/preview', {
        requestId: randomUUID(), expectedSnapshot: review.snapshot, payload: { selections: choices },
      }, 201);
      if (selections.length > 1) {
        const incomplete = await preview(selections.slice(0, -1));
        check(!incomplete.gate.canComplete && incomplete.gate.gaps.length === 1 &&
          incomplete.gate.gaps[0].criterionId === selections.at(-1).criterionId, '漏选没有正确阻塞验收。');
      }
      if (selections.length) check((await preview(selections)).gate.canComplete, '选齐证据后仍有缺口。');
      same(await request(path), review, '预览不应更改决定、处置或验收状态。');
    }
    return { phase, commit, projectId: receipt.restoredProjectId, changeId: change, version: review.snapshot.version,
      archiveSha256: sha(bytes), reviewSha256: sha(JSON.stringify(review)), decisions: review.snapshot.decisionCount,
      dispositions: review.snapshot.dispositionCount, evidence: review.snapshot.evidenceCount,
      attachments: original.attachments.length, handoffs: snapshots.length,
      bindingVersion: rebound.version, gaps: review.gate.gaps.length };
  } finally {
    try { await app?.close(); }
    finally { await rm(dir, { recursive: true, force: true, maxRetries: 3 }); }
  }
}

try { console.log(JSON.stringify(await verify())); }
catch (error) {
  console.error('恢复复验未通过。' + (error instanceof Error ? error.message : '未能读取恢复包。'));
  process.exitCode = 1;
}
