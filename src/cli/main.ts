#!/usr/bin/env node
import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { decodeSecret, encodeSecret } from '../shared/credentials.js';
import { readTestReport } from './test-reports.js';
import { readJUnitCases } from './junit.js';
import { bindings, suggestMappings } from './test-mapping.js';
import { inspectSources, inventorySources, type Inspection } from './assertion-sources.js';
import { compareField, type CoverageSnapshot } from '../shared/field-coverage.js';
import { suggestFields } from '../shared/field-suggestions.js';
import { renderTestSuggestion } from '../shared/test-advice.js';
import { renderCheck, summarizeCheck } from './evidence-check.js';
import { attachMutations, impactBasis, impactSnapshot, renderImpact } from './impact-report.js';
import { gitBlobs } from './impact.js';
import { inferImpactSources } from './impact-test-sources.js';
import { summarizeImpact } from '../shared/impact.js';
import { planDocument, reviewFields } from '../shared/impact-review.js';
import { suggestMutationPlan } from './mutation-plan.js';

import { CliError } from './error.js';
import { describeTest, runLocalTest } from './test-run.js';
import { startRequestId } from '../shared/test-run.js';
import { linkedTests } from '../shared/test-links.js';
import { specQualityHints, type SpecDraft } from '../shared/spec-quality.js';

let testRequestId: string | undefined;
type Grant = { requestId: string; sessionId?: string; generation?: number; writerToken: string };
class InputTooLarge extends Error {}
let pendingInputFile: string | undefined;
async function boundedBytes(source: AsyncIterable<unknown>, limit: number) {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of source) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += bytes.length;
    if (size > limit) throw new InputTooLarge();
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

async function boundedInput(source: AsyncIterable<unknown>, limit = 1024 * 1024) {
  return new TextDecoder('utf-8', { fatal: true }).decode(await boundedBytes(source, limit));
}

async function reportBytes(path: string, limit: number, label: string) {
  try { return await boundedBytes(createReadStream(resolve(path)), limit * 1024 * 1024); }
  catch (error) {
    if (error instanceof InputTooLarge) throw new CliError('INPUT_TOO_LARGE', `${label}不能超过 ${limit} MiB。`, 2);
    throw new CliError('INPUT_ERROR', `无法读取${label}。`, 6);
  }
}

function readJsonCases(bytes: Buffer, includeScope = false) {
  return readTestReport(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), includeScope);
}

async function reportInput(path: string, python?: string, mapPath?: string) {
  if ((python !== undefined && !isAbsolute(python)) || mapPath === '') {
    throw new CliError('INVALID_ARGUMENT', '请检查映射文件路径和 Python 解释器绝对路径。', 2);
  }
  const bytes = await reportBytes(path, 16, '单份测试报告');
  const mapping = mapPath ? await reportBytes(mapPath, 1, '测试映射文件') : undefined;
  return { bytes, mapping };
}

async function parseReport(path: string, exitStatus: string, python?: string, mapPath?: string, includeScope = false, suppliedMap?: Buffer) {
  if (!/^(0|[1-9]\d{0,9})$/.test(exitStatus)) throw new CliError('INVALID_ARGUMENT', '--exit-status 必须是测试进程的非负整数退出码。', 2);
  const { bytes, mapping = suppliedMap } = await reportInput(path, python, mapPath);
  let parsed, linked, entries;
  try {
    parsed = python ? readJUnitCases(bytes, python) : readJsonCases(bytes, includeScope);
    ({ linked, entries } = bindings(parsed.cases, mapping));
  }
  catch {
    throw new CliError('INVALID_TEST_REPORT', python
      ? '无法采集 JUnit XML，请检查 Python 解释器、报告格式、用例标识和映射是否唯一。'
      : '请检查 Vitest 或 Playwright JSON、测试标识和映射是否唯一。JUnit XML 需加 --python 解释器绝对路径。', 5);
  }
  if (!linked.size) throw new CliError('NO_TEST_LINKS', python
    ? '没有命中测试标识，请按 XML 中的 classname.name 完整匹配，检查模块前缀和参数后缀。'
    : '没有命中测试标识，请核对用例标题或用 evidence suggest 生成映射建议。', 5);
  return { bytes, mapping, parsed, linked, entries };
}

async function collectReport(path: string, baselineId: string, exitStatus: string, python?: string, mapPath?: string, inspection?: Inspection) {
  const { bytes, mapping, parsed, linked } = await parseReport(path, exitStatus, python, mapPath, !!inspection);
  let checks;
  try { checks = inspection && inspectSources(inspection, linked, python); }
  catch {
    throw new CliError('INVALID_TEST_SOURCE', '未采集。请在仓库根目录核对提交及 --test-source 的相对路径，每个文件须命中带 [assert:] 声明的用例。支持 unittest 或指定 --typescript 绝对路径的 Vitest，最多 16 个文件，每个 1 MiB。', 5);
  }
  const tests = Array.from(linked, ([key, { file, result }]) => ({ key, file, result, assertions: checks?.get(key) }));
  return {
    method: python ? 'JUnit XML' : `${parsed.framework} JSON`, result: parsed.success && exitStatus === '0' ? 'passed' : 'failed', exitStatus,
    report: { baselineId, framework: parsed.framework, sha256: createHash('sha256').update(bytes).digest('hex'), tests,
      ...('inconsistentSuite' in parsed && parsed.inconsistentSuite && { inconsistentSuite: true }),
      ...(mapping && { mappingSha256: createHash('sha256').update(mapping).digest('hex') }) },
  };
}

async function writePlan(path: string, content: string) {
  if (Buffer.byteLength(content) > 128 * 1024) throw new CliError('INPUT_TOO_LARGE', '变异计划超过 128 KiB，请减少字段。', 2);
  try {
    const folder = relative(await realpath(process.cwd()), await realpath(dirname(resolve(path))));
    if (folder !== '..' && !folder.startsWith('..' + sep) && !isAbsolute(folder)) {
      throw new CliError('INVALID_ARGUMENT', '请将变异计划保存到仓库外的新文件。', 2);
    }
    await writeFile(resolve(path), content, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError('PLAN_WRITE_FAILED', '无法保存变异计划，请指定仓库外可写的新文件，不覆盖已有文件。', 6);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const [group, action, ...rest] = args;
  const runTest = group === 'test' && action === 'run';
  const split = runTest ? rest.indexOf('--') : -1;
  const testArgs = split < 0 ? [] : rest.splice(split).slice(1);
  const flags = new Map<string, string>();
  const testSources: string[] = [];
  let json = false;
  let stdin = false;
  for (let i = 0; i < rest.length; i++) {
    const key = rest[i];
    if (key === '--json') { json = true; continue; }
    if (key === '--stdin') { if (stdin) throw new CliError('INVALID_ARGUMENT', '参数重复。', 2); stdin = true; continue; }
    if (!key.startsWith('--') || !rest[i + 1] || rest[i + 1].startsWith('--') || (flags.has(key) && key !== '--test-source')) throw new CliError('INVALID_ARGUMENT', '参数无效或重复。', 2);
    if (key === '--test-source') testSources.push(rest[i + 1]);
    flags.set(key, rest[++i]);
  }
  const required = (key: string) => {
    const value = flags.get(key);
    if (!value) throw new CliError('INVALID_ARGUMENT', `缺少参数 ${key}。`, 2);
    return value;
  };
  const number = (key: string) => {
    const raw = required(key);
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1) throw new CliError('INVALID_ARGUMENT', `${key} 必须是正整数。`, 2);
    return value;
  };
  let server: URL;
  try { server = new URL(flags.get('--server') ?? 'http://127.0.0.1:43127'); }
  catch { throw new CliError('INVALID_SERVER', '服务地址无效。', 2); }
  if (server.protocol !== 'http:' || server.hostname !== '127.0.0.1' || server.username || server.password || server.pathname !== '/' || server.search || server.hash) throw new CliError('INVALID_SERVER', 'CLI 只连接本机 127.0.0.1 服务。', 2);
  const allowedCommon = ['--server', '--data-dir'];
  const impactOptions = ['--impact-map', '--test-map', '--grant-file', '--mutations', '--python', '--typescript',
    '--report', '--test-source', '--claimed-commit', '--claimed-clean', '--exit-status', '--mutation-plan'];
  const allowed = group === 'project' && action === 'list' ? []
    : group === 'task' && action === 'list' ? []
    : group === 'task' && action === 'show' ? ['--id']
    : group === 'task' && action === 'note' ? ['--id', '--version', '--message', '--request-id']
    : group === 'workspace' && action === 'list' ? ['--project']
      : group === 'workspace' && action === 'observe' ? ['--workspace', '--binding-version', '--grant-file', '--request-id', '--untracked-file']
      : group === 'change' && action === 'list' ? ['--project']
        : group === 'change' && action === 'show' ? ['--change']
        : group === 'spec' && action === 'check' ? ['--change', '--draft-version', '--baseline']
          : group === 'checkpoint' && action === 'list' ? ['--change']
            : group === 'checkpoint' && action === 'save' ? ['--change', '--grant-file', '--version', '--observation', '--request-id', '--file', '--pending-file']
              : group === 'receipt' && action === 'show' ? ['--request-id']
          : group === 'handoff' && action === 'create' ? ['--change', '--grant-file', '--request-id']
            : group === 'handoff' && action === 'show' ? ['--change', '--snapshot', '--file']
          : group === 'run' && action === 'add' ? ['--change', '--workspace', '--grant-file', '--method', '--result', '--exit-status', '--claimed-commit', '--claimed-clean', '--notes', '--request-id']
            : group === 'run' && action === 'list' ? ['--change']
            : runTest ? ['--change', '--grant-file', '--request-id', '--baseline', '--workspace', '--timeout-ms', '--python', '--test-map', '--test-source', '--typescript']
            : group === 'evidence' && action === 'suggest' ? ['--change', '--baseline', '--draft-version', '--report', '--python', '--test-map', '--draft']
            : group === 'evidence' && action === 'impact' ? ['--change', '--workspace', '--base', ...impactOptions]
            : group === 'evidence' && action === 'compare' ? ['--change', '--workspace', '--grant-file', '--report', '--python', '--test-map', '--test-source', '--typescript', '--claimed-commit', '--claimed-clean', '--exit-status']
          : group === 'evidence' && action === 'add' ? ['--change', '--grant-file', '--execution', '--criterion-baseline', '--criterion-id', '--criterion-revision', '--criterion-index', '--result', '--actual-commit', '--notes', '--attachment', '--request-id']
            : group === 'evidence' && (action === 'collect' || action === 'check') ? ['--change', '--workspace', '--grant-file', '--baseline', '--report', '--python', '--test-map', '--test-source', '--typescript', '--claimed-commit', '--claimed-clean', '--exit-status', '--request-id']
            : group === 'evidence' && action === 'list' ? ['--change']
          : group === 'target' && action === 'add' ? ['--change', '--grant-file', '--commit', '--workspace', '--notes', '--request-id']
            : group === 'target' && action === 'list' ? ['--change']
          : group === 'proposal' && action === 'submit' ? ['--change', '--grant-file', '--version', '--target', '--reason', '--evidence', '--request-id']
            : group === 'proposal' && action === 'list' ? ['--change']
          : group === 'attachment' && action === 'add' ? ['--project', '--grant-file', '--file', '--filename', '--content-type', '--request-id']
            : group === 'attachment' && action === 'list' ? ['--project']
          : group === 'review' && action === 'show' ? ['--change']
            : group === 'review' && action === 'preview' ? ['--change', '--grant-file', '--file', '--review-file', '--request-id']
              : group === 'review' && action === 'disposition-preview' ? ['--change', '--grant-file', '--version', '--file', '--request-id']
          : group === 'export' && action === 'start' ? ['--project', '--request-id']
            : group === 'export' && action === 'status' ? ['--operation']
              : group === 'export' && action === 'list' ? ['--project']
          : group === 'session' && action === 'start' ? ['--change', '--workspace', '--binding-version', '--version', '--tool', '--request-id', '--grant-file']
            : group === 'session' && action === 'release' ? ['--grant-file', '--version', '--request-id'] : null;
  if (!allowed || [...flags.keys()].some(key => !allowedCommon.includes(key) && !allowed.includes(key))) throw new CliError('INVALID_ARGUMENT', '命令或参数无效。', 2);
  const optionalFlags = ['--untracked-file', '--file', '--pending-file'];
  const optionalFor: Record<string, string[]> = { 'run add': ['--exit-status', '--claimed-commit', '--claimed-clean', '--notes'], 'evidence add': ['--actual-commit', '--notes', '--attachment', '--criterion-baseline', '--criterion-revision'], 'target add': ['--workspace', '--notes'], 'proposal submit': ['--target', '--evidence'], 'attachment add': ['--filename', '--content-type'], 'review preview': ['--review-file'] };
  optionalFor['evidence collect'] = optionalFor['evidence check'] = ['--python', '--test-map', '--test-source', '--typescript'];
  optionalFor['test run'] = [...optionalFor['evidence check'], '--request-id', '--workspace', '--baseline', '--timeout-ms'];
  optionalFor['spec check'] = ['--draft-version', '--baseline'];
  optionalFor['task note'] = ['--request-id'];
  optionalFor['evidence suggest'] = ['--python', '--test-map', '--draft', '--baseline', '--draft-version'];
  optionalFor['evidence compare'] = ['--python', '--test-map', '--typescript'];
  optionalFor['evidence impact'] = impactOptions;
  const optionalHere = optionalFor[`${group} ${action}`] ?? [];
  for (const key of allowed.filter(key => !optionalFlags.includes(key) && !optionalHere.includes(key) && !(group === 'handoff' && action === 'show' && (key === '--change' || key === '--snapshot')))) required(key);
  if (group === 'handoff' && action === 'show') {
    if (Number(flags.has('--change')) + Number(flags.has('--snapshot')) !== 1) throw new CliError('INVALID_ARGUMENT', '请指定 --change 或 --snapshot 其中之一。', 2);
    if (!flags.has('--snapshot') && flags.has('--file')) throw new CliError('INVALID_ARGUMENT', '--file 只能与 --snapshot 搭配。', 2);
  }
  if (group === 'checkpoint' && action === 'save') {
    if (Number(stdin) + Number(flags.has('--file')) + Number(flags.has('--pending-file')) !== 1) throw new CliError('INVALID_ARGUMENT', '请指定 --file、--stdin 或 --pending-file 其中之一。', 2);
  } else if (stdin) throw new CliError('INVALID_ARGUMENT', '此命令不支持 --stdin。', 2);
  if (flags.has('--version')) number('--version');
  if (flags.has('--draft-version') && flags.has('--baseline')) throw new CliError('INVALID_ARGUMENT', '请选择要核对的草案版本或冻结基线。', 2);
  if (flags.has('--binding-version')) number('--binding-version');
  if (flags.has('--criterion-index')) number('--criterion-index');
  if (runTest) {
    describeTest(testArgs);
    if (flags.has('--timeout-ms') && number('--timeout-ms') > 3600000) throw new CliError('INVALID_ARGUMENT', '测试超时上限为 3600000 毫秒。', 2);
    if (flags.has('--python') && !isAbsolute(required('--python'))) throw new CliError('INVALID_ARGUMENT', '--python 需要解释器绝对路径。', 2);
    testRequestId = flags.get('--request-id') ?? randomUUID();
    flags.set('--request-id', testRequestId);
  }
  if (flags.has('--result') && !['passed', 'failed', 'unknown'].includes(flags.get('--result')!)) throw new CliError('INVALID_ARGUMENT', '--result 只能是 passed、failed 或 unknown。', 2);
  if (flags.has('--claimed-clean') && !['true', 'false'].includes(flags.get('--claimed-clean')!)) throw new CliError('INVALID_ARGUMENT', '--claimed-clean 只能是 true 或 false。', 2);
  const dataDir = resolve(flags.get('--data-dir') ?? join(process.env.LOCALAPPDATA ?? join(homedir(), '.local', 'share'), 'SpecMill'));
  let encodedCredential: string;
  try { encodedCredential = await decodeSecret((await readFile(join(dataDir, 'cli-token'), 'utf8')).trim()); }
  catch { throw new CliError('SERVICE_UNAVAILABLE', '无法读取 CLI 凭据，请先启动本机服务并检查数据目录。', 6); }
  let agentToken = encodedCredential;
  if (encodedCredential.startsWith('{')) {
    let credential: unknown;
    try { credential = JSON.parse(encodedCredential); } catch { throw new CliError('SERVICE_UNAVAILABLE', 'CLI 凭据格式无效，请重启本机服务。', 6); }
    if (!credential || typeof credential !== 'object' || !('format' in credential) || credential.format !== 'specmill-cli-1' || !('token' in credential) || typeof credential.token !== 'string' || !/^[0-9a-f]{64}$/.test(credential.token) || !('port' in credential) || typeof credential.port !== 'number' || !Number.isInteger(credential.port) || credential.port < 1 || credential.port > 65535) throw new CliError('SERVICE_UNAVAILABLE', 'CLI 凭据格式无效，请重启本机服务。', 6);
    if (Number(server.port || '80') !== credential.port) throw new CliError('SERVER_MISMATCH', '服务端口与数据目录中的 CLI 凭据不匹配；请检查 --server 与 --data-dir。', 2);
    agentToken = credential.token;
  }
  if (!/^[0-9a-f]{64}$/.test(agentToken)) throw new CliError('SERVICE_UNAVAILABLE', 'CLI 凭据格式无效，请重启本机服务。', 6);
  async function request(path: string, body?: unknown, writerToken?: string) {
    let response: Response;
    try {
      response = await fetch(new URL(path, server), { method: body === undefined ? 'GET' : 'POST', redirect: 'error', headers: { Authorization: `Bearer ${agentToken}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(writerToken ? { 'X-SpecMill-Writer-Token': writerToken } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(30000) });
    } catch { throw new CliError('SERVICE_UNAVAILABLE', '无法连接本机服务；写入结果可能未知，请使用原请求标识重试。', 6); }
    const value = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (!response.ok) {
      const exitCode = response.status === 401 || response.status === 403 ? 4 : response.status === 409 ? 3 : response.status === 422 ? 5 : response.status === 400 || response.status === 413 ? 2 : 6;
      const details = Object.fromEntries(['requestId', 'currentVersion', 'dimension', 'used', 'requestedIncrement', 'limit'].filter(key => value?.[key] !== undefined).map(key => [key, value?.[key]]));
      throw new CliError(typeof value?.code === 'string' ? value.code : 'SERVICE_ERROR', typeof value?.message === 'string' ? value.message : '本机服务请求失败。', exitCode, details);
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CliError('INVALID_RESPONSE', '服务响应不完整；写入结果可能未知，请使用原请求标识重试。', 6);
    return value;
  }
  async function requestRaw(path: string, content: Buffer, writerToken: string) {
    let response: Response;
    try {
      response = await fetch(new URL(path, server), { method: 'POST', redirect: 'error', headers: { Authorization: `Bearer ${agentToken}`, 'X-SpecMill-Writer-Token': writerToken, 'Content-Type': 'application/octet-stream', 'Content-Length': String(content.length) }, body: new Uint8Array(content), signal: AbortSignal.timeout(60000) });
    } catch { throw new CliError('SERVICE_UNAVAILABLE', '无法连接本机服务；上传结果可能未知，请使用原请求标识重试。', 6); }
    const value = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (!response.ok) {
      const exitCode = response.status === 401 || response.status === 403 ? 4 : response.status === 409 ? 3 : response.status === 422 ? 5 : response.status === 400 || response.status === 413 ? 2 : 6;
      const details = Object.fromEntries(['requestId', 'dimension', 'used', 'requestedIncrement', 'limit'].filter(key => value?.[key] !== undefined).map(key => [key, value?.[key]]));
      throw new CliError(typeof value?.code === 'string' ? value.code : 'SERVICE_ERROR', typeof value?.message === 'string' ? value.message : '本机服务请求失败。', exitCode, details);
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CliError('INVALID_RESPONSE', '服务响应不完整；上传结果可能未知，请使用原请求标识重试。', 6);
    return value;
  }
  async function readGrant() {
    let grant: Grant;
    try { grant = JSON.parse(await decodeSecret(await readFile(resolve(required('--grant-file')), 'utf8'))) as Grant; }
    catch { throw new CliError('GRANT_FILE_ERROR', '无法读取写会话授权文件。', 6); }
    if (typeof grant.sessionId !== 'string' || typeof grant.generation !== 'number' || typeof grant.writerToken !== 'string') throw new CliError('GRANT_FILE_ERROR', '写会话授权文件无效。', 2);
    return grant as Grant & { sessionId: string; generation: number };
  }
  async function savedDraft(ref: string) {
    const change = await request(ref);
    const draft = change.draft;
    if (!draft || typeof draft !== 'object' || !('criteria' in draft) || !Array.isArray(draft.criteria) ||
        !draft.criteria.every((text: unknown) => typeof text === 'string') || typeof change.projectId !== 'string' || typeof change.version !== 'number') {
      throw new CliError('INVALID_RESPONSE', '未能核对草案内容，请检查服务版本。', 6);
    }
    if (change.phase !== 'Draft' && change.phase !== 'Working') throw new CliError('INVALID_STATE', '请在可编辑的草案或开发中变更上比对。', 3);
    return { projectId: change.projectId, version: change.version, criteria: draft.criteria as string[] };
  }
  async function currentWorkspace(projectId: string) {
    const project = await request('/api/v1/projects/' + encodeURIComponent(projectId) + '/workspaces') as {
      workspaces: { id: string; path: string; version: number }[];
    };
    const binding = project.workspaces.find(w => w.id === required('--workspace'));
    if (!binding || relative(await realpath(binding.path), await realpath(process.cwd())) !== '') {
      throw new CliError('WORKSPACE_CHANGED', '请在此变更登记的工作区根目录运行比对。', 3);
    }
    return binding;
  }
  async function coverageReport(suppliedMap?: Buffer) {
    if (required('--claimed-clean') !== 'true') throw new CliError('INVALID_TEST_SOURCE', '请在干净的目标提交上重新运行测试后比对。', 5);
    const python = flags.get('--python');
    const exitStatus = required('--exit-status');
    const report = await parseReport(required('--report'), exitStatus, python,
      suppliedMap ? undefined : flags.get('--test-map'), true, suppliedMap);
    return { ...report, python, exitStatus, commit: required('--claimed-commit'), infer: !!suppliedMap && !testSources.length };
  }
  function inspectCoverage(changeId: string, change: { version: number; criteria: string[] },
    binding: { id: string; version: number }, report: Awaited<ReturnType<typeof coverageReport>>) {
    const { bytes, mapping, linked, parsed, entries, python, exitStatus, commit } = report;
    if (parsed.framework === 'playwright') throw new CliError('INVALID_TEST_SOURCE', '字段比对仅支持 unittest 和 Vitest。', 5);
    const criteria = change.criteria.map(text => ({ text }));
    let tests, inferred;
    if (report.infer) {
      try { inferred = inferImpactSources(gitBlobs(commit), change.criteria, entries, linked, parsed.framework); }
      catch {
        throw new CliError('INVALID_TEST_SOURCE', '无法唯一定位测试源码。请核对当前条件、测试映射与报告路径，或显式指定 --test-source（最多 16 个文件）。', 5);
      }
    }
    try {
      tests = inventorySources({ paths: inferred?.paths ?? testSources, commit, criteria, typescript: flags.get('--typescript') },
        inferred?.mapped ?? linked, python);
    } catch {
      throw new CliError('INVALID_TEST_SOURCE', '请核对提交、测试映射与源码。每个 --test-source 须命中当前条件关联的用例。请指定 --python 或 --typescript 绝对路径。', 5);
    }
    const coverage: CoverageSnapshot = {
      changeId, version: change.version, workspaceId: binding.id, bindingVersion: binding.version, commit,
      framework: parsed.framework, passed: parsed.success && exitStatus === '0', tests,
      reportSha256: createHash('sha256').update(bytes).digest('hex'),
      ...(mapping && { mappingSha256: createHash('sha256').update(mapping).digest('hex') }),
    };
    return { coverage, inferredTestSources: inferred?.paths };
  }
  let result: Record<string, unknown>;
  let rawMarkdown: string | undefined;
  if (group === 'task') {
    const base = '/api/v1/studio';
    if (action === 'list') result = await request(base);
    else {
      const path = base + '/issues/' + encodeURIComponent(required('--id'));
      if (action === 'note') {
        const expectedVersion = number('--version'), message = required('--message');
        const requestId = flags.get('--request-id') ?? createHash('sha256').update(JSON.stringify([path, expectedVersion, message])).digest('hex');
        const saved = await request(path + '/notes', { requestId, expectedVersion, message });
        result = { id: saved.id, version: saved.version, stage: saved.stage, requestId };
      } else {
        result = await request(path);
        const markdown = (result.documents as Record<string, string>)?.['NEXT.md'];
        if (typeof markdown !== 'string') throw new CliError('INVALID_RESPONSE', '缺少交接文档。', 6);
        rawMarkdown = markdown;
      }
    }
  } else if (group === 'project' && action === 'list') {
    result = await request('/api/v1/projects');
  } else if (group === 'workspace' && action === 'list') {
    result = await request(`/api/v1/projects/${encodeURIComponent(required('--project'))}/workspaces`);
  } else if (group === 'workspace' && action === 'observe') {
    const grant = await readGrant();
    let selectedUntracked: string[] = [];
    if (flags.has('--untracked-file')) {
      try { selectedUntracked = (await boundedInput(createReadStream(resolve(required('--untracked-file'))))).split(/\r?\n/).filter(Boolean); }
      catch { throw new CliError('INPUT_ERROR', '无法读取未跟踪文件列表。', 6); }
    }
    result = await request(`/api/v1/workspaces/${encodeURIComponent(required('--workspace'))}/observations`, { requestId: required('--request-id'), expectedBindingVersion: number('--binding-version'), selectedUntracked, writerSessionId: grant.sessionId, generation: grant.generation }, grant.writerToken);
  } else if (group === 'change' && action === 'list') {
    result = await request(`/api/v1/projects/${encodeURIComponent(required('--project'))}/changes`);
  } else if (group === 'change' && action === 'show') {
    result = await request(`/api/v1/changes/${encodeURIComponent(required('--change'))}`);
  } else if (group === 'spec' && action === 'check') {
    const changeId = required('--change');
    const change = await request('/api/v1/changes/' + encodeURIComponent(changeId)) as {
      id: string; version: number; draft: SpecDraft & { revisionId: string };
      baselineId: string | null; basis: { id?: string; goal: string; scope: string; criteria: { text: string }[] };
    };
    const baselineId = flags.get('--baseline');
    if (baselineId && (change.baselineId !== baselineId || change.basis?.id !== baselineId)) throw new CliError('BASELINE_CHANGED', '指定基线与当前冻结基线不一致。', 3);
    if (flags.has('--draft-version') && number('--draft-version') !== change.version) throw new CliError('VERSION_CONFLICT', '草案版本已经变化，请核对后再自查。', 3);
    const source = baselineId ? 'baseline' : 'draft';
    const spec = baselineId ? change.basis : change.draft;
    if (change.id !== changeId || !Number.isSafeInteger(change.version) || !Array.isArray(spec?.criteria) || typeof spec.goal !== 'string' || typeof spec.scope !== 'string') {
      throw new CliError('INVALID_RESPONSE', '未能读取指定规格，请核对服务版本。', 6);
    }
    const criteria = baselineId ? change.basis.criteria.map(row => row?.text) : change.draft.criteria;
    if (!criteria.every(row => typeof row === 'string')) throw new CliError('INVALID_RESPONSE', '验收条件不完整，无法自查。', 6);
    const hints = specQualityHints({ goal: spec.goal, scope: spec.scope, criteria });
    result = { changeId, source, version: change.version, baselineId, conditionCount: criteria.length, hints };
    rawMarkdown = [
      `规格自查 · ${baselineId ? '冻结基线 ' + baselineId : '草案版本 ' + change.version} · ${criteria.length} 项条件`,
      ...hints.map(hint => (hint.conditions.length ? '条件 ' + hint.conditions.join('、') : '目标或范围') + ' · ' + hint.advice +
        (hint.example ? '\n  可试场景 · ' + hint.example : '')),
      !criteria.length ? '尚无验收条件。' : hints.length ? '仅供复核，未修改规格或验收状态。' : '未发现规则可识别的缺口，仍需人工核对预期和覆盖范围。',
    ].join('\n');
  } else if (group === 'checkpoint' && action === 'list') {
    result = await request(`/api/v1/changes/${encodeURIComponent(required('--change'))}/checkpoints`);
  } else if (group === 'receipt' && action === 'show') {
    result = await request(`/api/v1/receipts/${encodeURIComponent(required('--request-id'))}`);
  } else if (group === 'checkpoint' && action === 'save') {
    const grant = await readGrant();
    let input: string;
    try {
      if (flags.has('--pending-file')) {
        pendingInputFile = resolve(required('--pending-file'));
        input = await decodeSecret(await boundedInput(createReadStream(pendingInputFile), 4 * 1024 * 1024));
      }
      else input = await boundedInput(stdin ? process.stdin : createReadStream(resolve(required('--file'))));
      if (Buffer.byteLength(input, 'utf8') > 1024 * 1024) throw new InputTooLarge();
    } catch (error) {
      if (error instanceof InputTooLarge || error instanceof TypeError) throw new CliError('INPUT_ERROR', '正文超过 1 MiB 或不是有效 UTF-8。', 2);
      throw new CliError('INPUT_ERROR', '无法读取保存点正文。', 6);
    }
    if (stdin) {
      try {
        const staging = join(dataDir, 'staging');
        await mkdir(staging, { recursive: true, mode: 0o700 });
        const temporaryInput = join(staging, `checkpoint-input-${randomUUID()}.enc`);
        await writeFile(temporaryInput, await encodeSecret(input), { flag: 'wx', mode: 0o600 });
        pendingInputFile = temporaryInput;
      } catch { throw new CliError('INPUT_ERROR', '无法保护标准输入正文，尚未提交。', 6); }
    }
    let content: unknown;
    try { content = JSON.parse(input) as unknown; } catch { throw new CliError('INVALID_ARGUMENT', '保存点正文不是有效 JSON。', 2); }
    if (!content || typeof content !== 'object' || Array.isArray(content)) throw new CliError('INVALID_ARGUMENT', '保存点正文必须是 JSON 对象。', 2);
    if ('observationId' in content) throw new CliError('INVALID_ARGUMENT', '正文不能包含 observationId，请通过 --observation 指定。', 2);
    result = await request(`/api/v1/changes/${encodeURIComponent(required('--change'))}/checkpoints`, { requestId: required('--request-id'), expectedVersion: number('--version'), writerSessionId: grant.sessionId, generation: grant.generation, payload: { ...content, observationId: required('--observation') } }, grant.writerToken);
  } else if (group === 'handoff' && action === 'create') {
    const grant = await readGrant();
    result = await request(`/api/v1/changes/${encodeURIComponent(required('--change'))}/handoffs`, { requestId: required('--request-id'), writerSessionId: grant.sessionId, generation: grant.generation }, grant.writerToken);
  } else if (group === 'handoff' && action === 'show') {
    if (flags.has('--change')) {
      result = await request(`/api/v1/changes/${encodeURIComponent(flags.get('--change')!)}/handoffs`);
    } else {
      const rendered = await request(`/api/v1/handoffs/${encodeURIComponent(flags.get('--snapshot')!)}/render`) as { snapshotId?: string; markdown?: string; sha256?: string };
      if (typeof rendered.markdown !== 'string' || typeof rendered.snapshotId !== 'string' || typeof rendered.sha256 !== 'string') throw new CliError('INVALID_RESPONSE', '交接材料响应不完整。', 6);
      if (flags.has('--file')) {
        const target = resolve(flags.get('--file')!);
        // 不覆盖未知现有文件：输出失败不影响已保存的快照，可换路径重试。
        try { await writeFile(target, rendered.markdown, { flag: 'wx' }); }
        catch (error) {
          if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST') throw new CliError('OUTPUT_FILE_EXISTS', '目标文件已存在，不会覆盖；请改用新的输出路径。', 6);
          throw new CliError('OUTPUT_WRITE_FAILED', '无法写出交接材料文件；快照不受影响，可重试。', 6);
        }
        result = { snapshotId: rendered.snapshotId, file: target, sha256: rendered.sha256 };
      } else if (json) {
        result = { snapshotId: rendered.snapshotId, sha256: rendered.sha256, markdown: rendered.markdown };
      } else {
        result = { snapshotId: rendered.snapshotId, sha256: rendered.sha256, markdown: rendered.markdown };
        rawMarkdown = rendered.markdown;
      }
    }
  } else if (group === 'run' && action === 'add') {
    const grant = await readGrant();
    result = await request(`/api/v1/changes/${encodeURIComponent(required('--change'))}/executions`, { requestId: required('--request-id'), writerSessionId: grant.sessionId, generation: grant.generation, workspaceId: required('--workspace'), payload: {
      method: required('--method'), result: required('--result') as 'passed' | 'failed' | 'unknown',
      exitStatus: flags.get('--exit-status'), claimedCommit: flags.get('--claimed-commit'),
      claimedClean: flags.has('--claimed-clean') ? flags.get('--claimed-clean') === 'true' : undefined, notes: flags.get('--notes'),
    } }, grant.writerToken);
  } else if (group === 'run' && action === 'list') {
    result = await request(`/api/v1/changes/${encodeURIComponent(required('--change'))}/executions`);
  } else if (group === 'evidence' && action === 'suggest') {
    const ref = '/api/v1/changes/' + encodeURIComponent(required('--change'));
    let basis, criteria;
    if (flags.has('--draft-version')) {
      const version = number('--draft-version');
      const change = await savedDraft(ref);
      if (change.version !== version) throw new CliError('VERSION_CONFLICT', '草案版本已变化，请刷新后重新生成映射。', 3);
      basis = { draftVersion: version };
      criteria = change.criteria.map((text, i) => ({ text, index: i + 1 }));
    } else {
      const review = await request(ref + '/review');
      const context = review.context;
      if (!context || typeof context !== 'object' || !('baselineId' in context) || typeof context.baselineId !== 'string' ||
          !Array.isArray(review.criteria) || review.criteria.some(row => typeof row?.text !== 'string' || !Number.isInteger(row.index))) {
        throw new CliError('INVALID_RESPONSE', '未能核对冻结条件，请检查服务版本。', 6);
      }
      if (flags.has('--baseline') && required('--baseline') !== context.baselineId) {
        throw new CliError('BASELINE_CHANGED', '冻结基线已变化，请核对后重新生成建议。', 3);
      }
      basis = { baselineId: context.baselineId };
      criteria = review.criteria;
    }
    const python = flags.get('--python');
    const { bytes, mapping } = await reportInput(required('--report'), python, flags.get('--test-map'));
    let proposal;
    try {
      const { cases } = python ? readJUnitCases(bytes, python) : readJsonCases(bytes);
      proposal = suggestMappings(criteria, cases, mapping);
    } catch {
      throw new CliError('INVALID_TEST_REPORT', '请检查报告、重复的标识和已有映射。JUnit XML 需指定 --python 绝对路径。', 5);
    }
    const { suggestions, draft, added } = proposal;
    const draftFile = flags.has('--draft') && added ? resolve(required('--draft')) : null;
    if (draftFile) {
      const content = JSON.stringify(draft, null, 2) + '\n';
      if (draft.length > 1000 || Buffer.byteLength(content) > 1024 * 1024) throw new CliError('INPUT_TOO_LARGE', '建议映射超出 1,000 项或 1 MiB，请分批核对。', 2);
      try { await writeFile(draftFile, content, { flag: 'wx', mode: 0o600 }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new CliError('DRAFT_EXISTS', '草稿路径已存在，请指定新文件。', 6);
        throw new CliError('DRAFT_WRITE_FAILED', '写入建议草稿失败，请核对目标路径。', 6);
      }
    }
    result = { ...basis, reportSha256: createHash('sha256').update(bytes).digest('hex'),
      suggestions, added, draftFile, notice: '仅按名称建议，未写入工作台。请核对真实断言后再用 --test-map 采集。' };
  } else if (group === 'evidence' && action === 'impact') {
    const changeId = required('--change');
    const ref = '/api/v1/changes/' + encodeURIComponent(changeId);
    const change = impactBasis(await request(ref));
    if (!change) throw new CliError('INVALID_RESPONSE', '无法核对已保存条件或冻结基线。', 6);
    const binding = await currentWorkspace(change.projectId);
    const paths = flags.has('--impact-map') ? await reportBytes(required('--impact-map'), 1, '影响映射') : undefined;
    const tests = flags.has('--test-map') ? await reportBytes(required('--test-map'), 1, '测试映射') : undefined;
    const python = flags.get('--python');
    const typescript = flags.get('--typescript');
    const planPath = flags.get('--mutation-plan');
    const compare = flags.has('--report');
    if ((python && typescript) || (python && !isAbsolute(python)) || (typescript && !isAbsolute(typescript)) ||
        (!compare && !tests && (python || typescript))) {
      throw new CliError('INVALID_ARGUMENT', '请指定一个可信的 --python 或 --typescript 绝对路径，并提供 --test-map 或 --report。', 2);
    }
    if (planPath && (!python || !tests)) throw new CliError('INVALID_ARGUMENT', '--mutation-plan 需要 --python 和 --test-map。', 2);
    if (compare && !tests) required('--test-source');
    if (!compare && (testSources.length || planPath || ['--exit-status', '--claimed-commit', '--claimed-clean'].some(key => flags.has(key)))) {
      throw new CliError('INVALID_ARGUMENT', '核对字段及生成计划需要 --report。', 2);
    }
    const report = compare ? await coverageReport(tests) : undefined;
    const parsers = tests ? { python, typescript, report: report && { linked: report.linked, paths: testSources } } : undefined;
    let impact;
    try { impact = impactSnapshot(change, changeId, binding, required('--base'), paths, tests, parsers); }
    catch {
      throw new CliError('INVALID_IMPACT', '请核对提交、映射与解析器。最多 500 个变更文件。源码建议限 16 个测试文件，每个 1 MiB，文件树 4 MiB，最多 256 条建议。', 5);
    }
    if (flags.has('--mutations')) {
      const bytes = await reportBytes(required('--mutations'), 1, '变异报告');
      try { impact = attachMutations(impact, change.criteria, bytes, tests); }
      catch {
        throw new CliError('INVALID_MUTATIONS', '请核对变异报告格式、目标提交和 --test-map。每条结果需匹配当前条件和完整测试名。', 5);
      }
    }
    let fields, inferredTestSources;
    if (report) {
      if (report.commit !== impact.commit) throw new CliError('INVALID_TEST_SOURCE', '测试提交与影响分析的目标提交不一致。', 5);
      const inspection = inspectCoverage(changeId, change, binding, report);
      impact.coverage = inspection.coverage;
      inferredTestSources = inspection.inferredTestSources;
      fields = reviewFields(change.criteria, impact.coverage);
      if (!fields) throw new CliError('INPUT_TOO_LARGE', '本次字段超过 1,000 项，请分批核对。', 2);
      if (python && tests && impact.coverage.passed) {
        try { impact.mutationPlan = suggestMutationPlan(impact.coverage, fields.map(({ key, field, index }) => ({ key, field, index })), tests, python); }
        catch { throw new CliError('INVALID_TEST_SOURCE', '无法生成变异计划，请核对测试映射和提交中的 Python 文件。', 5); }
      }
    }
    const plan = impact.mutationPlan?.plan;
    const planFile = plan?.length ? planPath : undefined;
    const grant = flags.has('--grant-file') ? await readGrant() : undefined;
    if (planFile && plan) await writePlan(planFile, JSON.stringify(planDocument(impact.commit, plan)) + '\n');
    const published = !!grant;
    if (grant) {
      try {
        const reply = await request(ref + '/impact', { writerSessionId: grant.sessionId, generation: grant.generation, impact }, grant.writerToken);
        if (reply.status !== 'ready') throw new CliError('INVALID_RESPONSE', '未确认影响分析结果，请刷新后重试。', 6);
      } catch (error) {
        if (!planFile || !(error instanceof CliError)) throw error;
        throw new CliError(error.code, error.message + ' 计划已另存，重试发布时请去掉 --mutation-plan 或指定新文件。',
          error.exitCode, { ...error.details, planFile });
      }
    }
    const summary = summarizeImpact(impact, change.criteria, fields);
    result = { ...impact, ...summary, published, ...(inferredTestSources && { inferredTestSources }),
      ...(planPath && { planFile: planFile ?? null }) };
    rawMarkdown = renderImpact(impact, summary, published);
    if (inferredTestSources) rawMarkdown += '\n自动定位测试源码 · ' + inferredTestSources.join('、');
    if (planPath) rawMarkdown += planFile ? '\n计划已另存至 ' + planFile + '，请核对后单独确认执行。' : '\n无可生成的变异项，未写入计划文件。';
  } else if (group === 'evidence' && action === 'compare') {
    const grant = await readGrant();
    const changeId = required('--change');
    const ref = '/api/v1/changes/' + encodeURIComponent(changeId);
    const change = await savedDraft(ref);
    const binding = await currentWorkspace(change.projectId);
    const { coverage } = inspectCoverage(changeId, change, binding, await coverageReport());
    const { tests, commit } = coverage;
    const response = await request(ref + '/field-coverage', { writerSessionId: grant.sessionId, generation: grant.generation, coverage }, grant.writerToken);
    if (response.status !== 'ready') throw new CliError('INVALID_RESPONSE', '未确认比对结果，请刷新后重试。', 6);
    const fields = suggestFields(change.criteria.join('\n')).flatMap(row => row.candidates.map(({ field }) =>
      ({ index: row.index, key: row.key, field, ...compareField(coverage, row.key, field) })));
    result = { ...coverage, fields };
    const labels = { covered: '已覆盖', missing: '需补测', unknown: '待核对', unchecked: '未比对' };
    rawMarkdown = [
      `已比对 ${tests.length} 个关联用例 · ${commit.slice(0, 12)} · ${coverage.passed ? '测试通过' : '整次测试未通过'}`,
      ...fields.map(item => `条件 ${item.index} · ${item.key} · ${item.field} · ${labels[item.status]} · ${item.reason}` +
        (item.file ? ` · ${item.file}${item.line ? ':' + item.line : ''}` : '') + renderTestSuggestion(item.suggestion)),
      '可在 Web 选择规格摘录查看更多候选字段。比对不会修改规格或记录验收证据。',
    ].join('\n');
  } else if (runTest || (group === 'evidence' && (action === 'collect' || action === 'check'))) {
    const grant = await readGrant();
    if (!testSources.length && flags.has('--typescript')) throw new CliError('INVALID_ARGUMENT', '--typescript 需要和 --test-source 一起使用。', 2);
    const changeId = required('--change');
    const ref = '/api/v1/changes/' + encodeURIComponent(changeId);
    const requestId = required('--request-id');
    let inspection: Inspection | undefined;
    let capture: { observationId: string; durationMs: number } | undefined;
    let collected: Awaited<ReturnType<typeof collectReport>>;
    if (runTest) {
      const change = await request(ref) as {
        projectId: string; baselineId: string | null; basis: { criteria: { text: string }[] };
        activeSession?: { id: string; generation: number; workspaceId: string; bindingVersion: number };
      };
      const session = change.activeSession;
      if (!session || session.id !== grant.sessionId || session.generation !== grant.generation) throw new CliError('SESSION_EXPIRED', '需要此变更当前的写会话。', 3);
      if (!change.baselineId || (flags.has('--baseline') && required('--baseline') !== change.baselineId)) throw new CliError('BASELINE_CHANGED', '请核对当前冻结基线，测试尚未运行。', 3);
      if (!change.basis.criteria.some(row => linkedTests(row.text)?.length)) throw new CliError('NO_TEST_LINKS', '冻结条件没有可采集的 [test:...] 标识，测试尚未运行。', 5);
      if (flags.has('--workspace') && required('--workspace') !== session.workspaceId) throw new CliError('WORKSPACE_CHANGED', '请核对当前写会话的工作区。', 3);
      flags.set('--workspace', session.workspaceId);
      const binding = await currentWorkspace(change.projectId);
      if (session.bindingVersion !== binding.version) throw new CliError('WORKSPACE_CHANGED', '工作区已重新绑定，请重新取得写会话。', 3);
      const baselineId = change.baselineId;
      const start = await request('/api/v1/workspaces/' + encodeURIComponent(binding.id) + '/observations', {
        requestId: startRequestId(requestId), expectedBindingVersion: binding.version, selectedUntracked: [],
        writerSessionId: grant.sessionId, generation: grant.generation,
        testRun: { changeId, baselineId, requestId, ...describeTest(testArgs) },
      }, grant.writerToken);
      if (start.requestId !== startRequestId(requestId) || typeof start.resourceId !== 'string' || !start.resourceId ||
          typeof start.testHead !== 'string' || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(start.testHead)) {
        throw new CliError('INVALID_RESPONSE', '未取得有效的测试前观察，测试尚未运行。', 6);
      }
      flags.set('--claimed-commit', start.testHead);
      flags.set('--claimed-clean', 'true');
      if (testSources.length) inspection = { commit: start.testHead, paths: testSources, criteria: change.basis.criteria, typescript: flags.get('--typescript') };
      const run = await runLocalTest(testArgs, flags.has('--timeout-ms') ? number('--timeout-ms') : 600000, json, flags.has('--python'),
        (path, exitStatus) => collectReport(path, baselineId, exitStatus, flags.get('--python'), flags.get('--test-map'), inspection));
      collected = run.collected;
      capture = { observationId: start.resourceId, durationMs: run.durationMs };
    } else {
      if (testSources.length) {
        if (required('--claimed-clean') !== 'true') throw new CliError('INVALID_TEST_SOURCE', '测试时有未提交修改，不能按提交核对断言。可去掉 --test-source 仅采集报告。', 2);
        const review = await request(ref + '/review');
        const context = review.context;
        if (!context || typeof context !== 'object' || !('baselineId' in context) || context.baselineId !== required('--baseline') ||
            !Array.isArray(review.criteria) || review.criteria.some(row => typeof row?.text !== 'string')) {
          throw new CliError('BASELINE_CHANGED', '未能核对同一冻结基线，未采集报告。', 3);
        }
        inspection = { commit: required('--claimed-commit'), paths: testSources, criteria: review.criteria, typescript: flags.get('--typescript') };
      }
      collected = await collectReport(required('--report'), required('--baseline'), required('--exit-status'), flags.get('--python'), flags.get('--test-map'), inspection);
    }
    result = await request(ref + '/executions', {
      requestId, writerSessionId: grant.sessionId, generation: grant.generation, workspaceId: required('--workspace'),
      payload: { ...collected, claimedCommit: required('--claimed-commit'), claimedClean: required('--claimed-clean') === 'true', capture },
    }, grant.writerToken);
    const receipt = result.collection;
    if (result.requestId !== required('--request-id') || typeof result.resourceId !== 'string' || !result.resourceId || typeof result.recordVersion !== 'number' || typeof result.committedAt !== 'string' ||
        !receipt || typeof receipt !== 'object' || !('sha256' in receipt) || receipt.sha256 !== collected.report.sha256 ||
        !('baselineId' in receipt) || receipt.baselineId !== collected.report.baselineId || !('framework' in receipt) || receipt.framework !== collected.report.framework ||
        ('mappingSha256' in receipt ? receipt.mappingSha256 : undefined) !== collected.report.mappingSha256 ||
        !('outcomes' in receipt) || !Array.isArray(receipt.outcomes) || !receipt.outcomes.length) {
      throw new CliError('INVALID_RESPONSE', runTest ? '未收到匹配的采集回执。请用 receipt show 核对运行编号，避免重复运行。' : '未收到匹配的采集回执，请核对服务版本并使用原请求标识重试。', 6);
    }
    if (runTest && collected.result !== 'passed') process.exitCode = 1;
    if (runTest || action === 'check') {
      try {
        const review = await request(`/api/v1/changes/${encodeURIComponent(required('--change'))}/review`);
        const summary = summarizeCheck({
          executionId: result.resourceId, baselineId: collected.report.baselineId, claimedCommit: required('--claimed-commit'),
          claimedClean: required('--claimed-clean') === 'true', result: collected.result,
        }, receipt.outcomes, review);
        result.summary = summary;
        if (!json) rawMarkdown = (runTest ? `CLI 本机运行 · 请求编号 ${requestId}\n` : '') +
          renderCheck(summary, 'warning' in receipt && typeof receipt.warning === 'string' ? receipt.warning : undefined);
      } catch (error) {
        throw new CliError('COLLECTED_REVIEW_UNAVAILABLE', '报告已采集，尚未核对当前缺口。请用 review show 重新读取。', 6, {
          requestId: result.requestId, resourceId: result.resourceId, committedAt: result.committedAt, sha256: collected.report.sha256,
          reviewError: error instanceof CliError ? error.code : 'INVALID_RESPONSE',
        });
      }
    }
  } else if (group === 'evidence' && action === 'add') {
    const grant = await readGrant();
    if (Number(flags.has('--criterion-baseline')) + Number(flags.has('--criterion-revision')) !== 1) throw new CliError('INVALID_ARGUMENT', '请指定 --criterion-baseline 或 --criterion-revision 其中之一。', 2);
    if (flags.has('--criterion-baseline') && !flags.has('--criterion-id')) throw new CliError('INVALID_ARGUMENT', '基线条件需要 --criterion-id 指向稳定条件标识。', 2);
    result = await request(`/api/v1/changes/${encodeURIComponent(required('--change'))}/evidence`, { requestId: required('--request-id'), writerSessionId: grant.sessionId, generation: grant.generation, payload: {
      executionId: required('--execution'),
      criterion: flags.has('--criterion-baseline') ? { kind: 'baseline', baselineId: flags.get('--criterion-baseline')!, criterionId: required('--criterion-id') } : { kind: 'draft', revisionId: flags.get('--criterion-revision')! },
      criterionIndex: number('--criterion-index'), result: required('--result') as 'passed' | 'failed',
      actualCommit: flags.get('--actual-commit'), notes: flags.get('--notes'),
      attachmentIds: flags.get('--attachment')?.split(',').map(item => item.trim()).filter(Boolean),
    } }, grant.writerToken);
  } else if (group === 'evidence' && action === 'list') {
    result = await request(`/api/v1/changes/${encodeURIComponent(required('--change'))}/evidence`);
  } else if (group === 'target' && action === 'add') {
    const grant = await readGrant();
    result = await request(`/api/v1/changes/${encodeURIComponent(required('--change'))}/acceptance-targets`, { requestId: required('--request-id'), writerSessionId: grant.sessionId, generation: grant.generation, payload: { commit: required('--commit'), workspaceId: flags.get('--workspace'), notes: flags.get('--notes') } }, grant.writerToken);
  } else if (group === 'target' && action === 'list') {
    result = await request(`/api/v1/changes/${encodeURIComponent(required('--change'))}/acceptance-targets`);
  } else if (group === 'proposal' && action === 'submit') {
    const grant = await readGrant();
    result = await request(`/api/v1/changes/${encodeURIComponent(required('--change'))}/acceptance-proposals`, { requestId: required('--request-id'), writerSessionId: grant.sessionId, generation: grant.generation, expectedVersion: number('--version'), payload: {
      reason: required('--reason'), targetId: flags.get('--target'), evidenceIds: flags.get('--evidence')?.split(',').map(item => item.trim()).filter(Boolean),
    } }, grant.writerToken);
  } else if (group === 'proposal' && action === 'list') {
    result = await request(`/api/v1/changes/${encodeURIComponent(required('--change'))}/acceptance-proposals`);
  } else if (group === 'attachment' && action === 'add') {
    const grant = await readGrant();
    let content: Buffer;
    try { content = await readFile(resolve(required('--file'))); }
    catch { throw new CliError('INPUT_ERROR', '无法读取附件文件。', 6); }
    if (content.length === 0) throw new CliError('INPUT_ERROR', '附件内容为空。', 2);
    if (content.length > 5 * 1024 * 1024) throw new CliError('INPUT_ERROR', '单个附件不能超过 5 MiB。', 2);
    const query = new URLSearchParams({ requestId: required('--request-id'), filename: flags.get('--filename') ?? resolve(required('--file')).split(/[\\/]/).pop()! });
    query.set('writerSessionId', grant.sessionId); query.set('generation', String(grant.generation));
    if (flags.has('--content-type')) query.set('contentType', flags.get('--content-type')!);
    result = await requestRaw(`/api/v1/projects/${encodeURIComponent(required('--project'))}/attachments?${query.toString()}`, content, grant.writerToken);
  } else if (group === 'attachment' && action === 'list') {
    result = await request(`/api/v1/projects/${encodeURIComponent(required('--project'))}/attachments`);
  } else if (group === 'review' && action === 'show') {
    result = await request(`/api/v1/changes/${encodeURIComponent(required('--change'))}/review`);
  } else if (group === 'review' && action === 'preview') {
    const grant = await readGrant();
    let selections: unknown;
    try { selections = JSON.parse(await boundedInput(createReadStream(resolve(required('--file'))))); }
    catch { throw new CliError('INPUT_ERROR', '无法读取选择文件。', 6); }
    let expectedSnapshot: unknown;
    if (flags.has('--review-file')) {
      let review: unknown;
      try { review = JSON.parse(await boundedInput(createReadStream(resolve(required('--review-file'))), 64 * 1024 * 1024)); }
      catch { throw new CliError('INPUT_ERROR', '无法读取审阅状态文件。', 6); }
      if (!review || typeof review !== 'object' || Array.isArray(review) || !('snapshot' in review) || !review.snapshot || typeof review.snapshot !== 'object' || Array.isArray(review.snapshot)) throw new CliError('INPUT_ERROR', '审阅状态文件缺少快照，请重新执行 review show。', 2);
      expectedSnapshot = review.snapshot;
    }
    result = await request(`/api/v1/changes/${encodeURIComponent(required('--change'))}/review/preview`, { requestId: required('--request-id'), writerSessionId: grant.sessionId, generation: grant.generation, ...(expectedSnapshot ? { expectedSnapshot } : {}), payload: { selections } }, grant.writerToken);
  } else if (group === 'review' && action === 'disposition-preview') {
    const grant = await readGrant();
    let rows: unknown;
    try { rows = JSON.parse(await boundedInput(createReadStream(resolve(required('--file'))))); }
    catch { throw new CliError('INPUT_ERROR', '无法读取处置行文件。', 6); }
    const version = number('--version');
    result = await request(`/api/v1/changes/${encodeURIComponent(required('--change'))}/review/failure-dispositions/preview`, { requestId: required('--request-id'), writerSessionId: grant.sessionId, generation: grant.generation, expectedVersion: version, payload: { rows } }, grant.writerToken);
  } else if (group === 'export' && action === 'start') {
    result = await request(`/api/v1/projects/${encodeURIComponent(required('--project'))}/exports`, { requestId: required('--request-id') });
  } else if (group === 'export' && action === 'status') {
    result = await request(`/api/v1/exports/${encodeURIComponent(required('--operation'))}`);
  } else if (group === 'export' && action === 'list') {
    result = await request(`/api/v1/projects/${encodeURIComponent(required('--project'))}/exports`);
  } else if (group === 'session' && action === 'start') {
    const changeId = required('--change');
    const requestId = required('--request-id');
    const grantFile = resolve(required('--grant-file'));
    const body = { requestId, expectedVersion: number('--version'), payload: { workspaceId: required('--workspace'), expectedBindingVersion: number('--binding-version'), toolLabel: required('--tool') } };
    let existing: Grant | undefined;
    try { existing = JSON.parse(await decodeSecret(await readFile(grantFile, 'utf8'))) as Grant; }
    catch (error) { if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT')) throw new CliError('GRANT_FILE_ERROR', '无法读取已有授权文件。', 6); }
    if (existing && (existing.requestId !== requestId || !/^[0-9a-f]{64}$/.test(existing.writerToken))) throw new CliError('GRANT_FILE_EXISTS', '授权文件已存在或无效，请使用新的文件路径。', 2);
    if (!existing) {
      existing = { requestId, writerToken: randomBytes(32).toString('hex') };
      try { await writeFile(grantFile, await encodeSecret(JSON.stringify(existing)), { flag: 'wx', mode: 0o600 }); }
      catch { throw new CliError('GRANT_FILE_ERROR', '无法创建授权文件，尚未申请会话。', 6); }
    }
    const response = await request(`/api/v1/changes/${encodeURIComponent(changeId)}/writer-sessions`, body, existing.writerToken);
    if (typeof response.requestId !== 'string' || typeof response.resourceId !== 'string' || typeof response.recordVersion !== 'number' || typeof response.committedAt !== 'string' || typeof response.generation !== 'number' || typeof response.active !== 'boolean') throw new CliError('INVALID_RESPONSE', '服务响应缺少回执；请使用原请求标识和授权文件重试。', 6);
    if (!response.active) throw new CliError('SESSION_EXPIRED', '会话已失效，不能重新使用原授权。', 3);
    if ((existing.sessionId && existing.sessionId !== response.resourceId) || (existing.generation && existing.generation !== response.generation)) throw new CliError('GRANT_FILE_EXISTS', '授权文件内容不匹配，请检查原请求。', 2);
    const grant: Grant = { requestId, sessionId: response.resourceId, generation: response.generation, writerToken: existing.writerToken };
    const temporary = `${grantFile}.${randomUUID()}.tmp`;
    try { await writeFile(temporary, await encodeSecret(JSON.stringify(grant)), { flag: 'wx', mode: 0o600 }); await rename(temporary, grantFile); }
    catch { await rm(temporary, { force: true }).catch(() => {}); throw new CliError('GRANT_FILE_ERROR', '会话可能已创建，请用原请求标识和授权文件重试。', 6); }
    result = { ...response, grantFile };
  } else if (group === 'session' && action === 'release') {
    const grant = await readGrant();
    result = await request(`/api/v1/writer-sessions/${encodeURIComponent(grant.sessionId)}/release`, { requestId: required('--request-id'), expectedVersion: number('--version'), generation: grant.generation }, grant.writerToken);
  } else throw new CliError('INVALID_ARGUMENT', '命令无效。', 2);
  if ((group === 'review' && (action === 'preview' || action === 'disposition-preview')) || (group === 'export' && action === 'start')) {
    if (result.requestId !== required('--request-id') || typeof result.resourceId !== 'string' || !result.resourceId || (group === 'export' && !['preparing', 'ready', 'failed', 'canceled'].includes(String(result.status)))) {
      throw new CliError('INVALID_RESPONSE', '服务响应缺少有效操作回执；结果可能未知，请使用原请求标识重试。', 6);
    }
  }
  if ((group === 'session' && action === 'release') || (group === 'workspace' && action === 'observe') || (group === 'checkpoint' && action === 'save') || (group === 'handoff' && action === 'create') || (group === 'run' && action === 'add') || (group === 'evidence' && action === 'add') || (group === 'target' && action === 'add') || (group === 'proposal' && action === 'submit') || (group === 'attachment' && action === 'add')) {
    if (typeof result.requestId !== 'string' || typeof result.resourceId !== 'string' || typeof result.recordVersion !== 'number' || typeof result.committedAt !== 'string') throw new CliError('INVALID_RESPONSE', '服务响应缺少回执；写入结果可能未知，请使用原请求标识重试。', 6);
  }
  if (pendingInputFile && stdin) {
    try { await rm(pendingInputFile); pendingInputFile = undefined; }
    catch { /* retained encrypted input is still usable if cleanup fails */ }
  }
  if (pendingInputFile) result = { ...result, retainedInputFile: pendingInputFile };
  if (rawMarkdown !== undefined && !json) process.stdout.write(`${rawMarkdown.endsWith('\n') ? rawMarkdown : `${rawMarkdown}\n`}`);
  else process.stdout.write(`${json ? JSON.stringify(result) : JSON.stringify(result, null, 2)}\n`);
}

main().catch((error: unknown) => {
  const failure = error instanceof CliError ? error : new CliError('SERVICE_UNAVAILABLE', '本机服务或文件不可用。', 6);
  process.stderr.write(`${JSON.stringify({ code: failure.code, message: failure.message, ...failure.details, ...(testRequestId ? { testRequestId } : {}), ...(pendingInputFile ? { pendingInputFile } : {}) })}\n`);
  process.exitCode = failure.exitCode;
});
