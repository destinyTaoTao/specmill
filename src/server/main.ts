#!/usr/bin/env node
import { randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { homedir } from 'node:os';
import { rename, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { loadRepositoryConfig } from './team/repository.js';
import { isExecutor } from './workflow/executor.js';
import { encodeSecret } from '../shared/credentials.js';

const args = process.argv.slice(2);
function option(name: string, fallback: string) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error(`${name} requires a value`);
  return args[index + 1];
}
const port = Number(option('--port', '43127'));
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
const dataDir = resolve(option('--data-dir', join(process.env.LOCALAPPDATA ?? join(homedir(), '.local', 'share'), 'SpecMill')));
// 静态页面相对包根解析：安装为全局包后从任意工作目录启动仍然有效。
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ownerToken = randomBytes(32).toString('hex');
const agentToken = randomBytes(32).toString('hex');
const launchToken = args.includes('--open') ? randomBytes(32).toString('hex') : undefined;
const agentBin = option('--pilot-agent', '');
const teamAgent = option('--team-agent', '');
const repositoryFile = option('--team-repository', '');
const executor = option('--team-executor', 'codex');
const model = option('--team-model', '') || undefined;
const workers = Number(option('--team-workers', '2'));
if (!isExecutor(executor)) throw new Error('--team-executor must be codex or pi');
if (!teamAgent && ['--team-executor', '--team-model', '--team-workers', '--team-repository'].some(flag => args.includes(flag))) {
  throw new Error('Team configuration requires --team-agent');
}
const repository = repositoryFile ? await loadRepositoryConfig(resolve(repositoryFile)) : undefined;
const app = await buildApp({ dataDir, port, ownerToken, agentToken, launchToken, webDir: join(packageRoot, 'dist'),
  pilot: agentBin ? { agentBin } : undefined, team: teamAgent ? { agentBin: teamAgent, executor, model, workers, repository } : undefined });
try {
  const temporary = join(dataDir, `cli-token-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, await encodeSecret(JSON.stringify({ format: 'specmill-cli-1', port, token: agentToken })), { flag: 'wx', mode: 0o600 });
    await rename(temporary, join(dataDir, 'cli-token'));
  } finally { await rm(temporary, { force: true }); }
  await app.listen({ host: '127.0.0.1', port });
  if (launchToken) {
    const launcher = process.platform === 'win32' ? join(process.env.SystemRoot!, 'explorer.exe') :
      process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open';
    execFile(launcher, ['http://127.0.0.1:' + port + '/#start=' + launchToken],
      { windowsHide: true, timeout: 10000 }, () => { /* The terminal also shows a manual sign-in option. */ });
  }
  const stop = () => { void app.close().catch(() => { process.exitCode = 1; }); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  console.log(`SpecMill: http://127.0.0.1:${port}\n本次登录口令：${ownerToken}\n数据目录：${dataDir}`);
  if (teamAgent) console.log(`团队工作流入口：http://127.0.0.1:${port}/?team`);
} catch (error) { await app.close(); throw error; }
