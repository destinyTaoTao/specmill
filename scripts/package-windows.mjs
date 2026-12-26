#!/usr/bin/env node
// Turn the *verified* npm archive into a self-contained Windows folder.
// Never pick up the working tree, a user data root, or a global npm config.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

async function digest(file) {
  const h = createHash('sha256');
  for await (const part of createReadStream(file)) h.update(part);
  return h.digest('hex');
}
const root = fileURLToPath(new URL('../', import.meta.url));
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const [artifact, expected, output] = process.argv.slice(2);
if (!artifact || !/^[a-f0-9]{64}$/i.test(expected) || !output || process.argv.length !== 5) {
  throw Error('用法 npm run package:windows -- <已验证的 tgz> <SHA-256> <新输出目录>');
}
if (process.platform !== 'win32' || process.arch !== 'x64' || !/^v24\./.test(process.version) || !process.env.npm_execpath) {
  throw Error('请在 Windows x64 上使用 Node.js 24 和 npm 运行。');
}
const tgz = await realpath(artifact);
if (await digest(tgz) !== expected.toLowerCase()) throw Error('安装包校验失败。');
const target = resolve(output);
await mkdir(target);
const directory = join(target, 'SpecMill-' + version);
const archive = join(target, 'SpecMill-' + version + '-windows-x64.zip');
const staging = await mkdtemp(join(tmpdir(), 'specmill-win-package-'));
const installed = join(staging, 'node_modules');
const runtime = join(directory, 'runtime');
const app = join(directory, 'app', 'node_modules');
await mkdir(runtime, { recursive: true });
await mkdir(app, { recursive: true });
const run = (exe, args, cwd) => execFileSync(exe, args, { cwd, shell: false, stdio: 'pipe', encoding: 'utf8',
  timeout: 300000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
const copied = [];
async function copyTree(src, dest) {
  const info = await lstat(src);
  if (info.isSymbolicLink()) throw Error('发布内容不能包含外部链接。');
  if (info.isDirectory()) {
    await mkdir(dest);
    for (const name of await readdir(src)) await copyTree(join(src, name), join(dest, name));
    return;
  }
  if (!info.isFile()) throw Error('发布内容包含非常规文件。');
  const name = relative(directory, dest).split(sep).join('/');
  if (/(?:^|\/)(?:\.git|\.env(?:\..*)?|cli-token|\.npmrc|\.specmill|.*\.sqlite(?:-wal|-shm)?|.*\.db(?:-wal|-shm)?)$/i.test(name)) {
    throw Error('发布内容含数据或凭据文件，请检查依赖。');
  }
  await copyFile(src, dest);
  copied.push(name);
}
const textFile = async (name, text) => {
  await writeFile(join(directory, name), text.replace(/\r?\n/g, '\r\n'), { flag: 'wx' });
  copied.push(name);
};
try {
  run(process.execPath, [process.env.npm_execpath, 'install', '--prefix', staging, '--offline', '--no-fund',
    '--no-audit', '--no-save', '--package-lock=false', '--omit=dev', '--loglevel=error', tgz], staging);
  const pkg = JSON.parse(await readFile(join(installed, 'specmill', 'package.json'), 'utf8'));
  if (pkg.name !== 'specmill' || pkg.version !== version) throw Error('已验证安装包与发布版本不一致。');
  for (const name of await readdir(installed)) {
    // npm's internal lock contains an absolute path to this machine. Windows
    // launches our direct entry points instead of path-dependent npm shims.
    if (name === '.bin' || name === '.package-lock.json') continue;
    await copyTree(join(installed, name), join(app, name));
  }
  await copyTree(await realpath(process.execPath), join(runtime, 'node.exe'));
  await copyTree(join(dirname(process.execPath), 'LICENSE'), join(runtime, 'LICENSE'));
  const shell = String.raw`@echo off
setlocal DisableDelayedExpansion
if not defined LOCALAPPDATA exit /b 1
set "PATH=%~dp0runtime;%PATH%"
set "SPECMILL_APP=%~dp0app\node_modules\specmill"
set "SPECMILL_HOME=%LOCALAPPDATA%\SpecMill-Studio"
set "SPECMILL_PORT=43147"
`;
  await textFile('Open-Workbench.cmd', shell + String.raw`title SpecMill ${version}
echo SpecMill ${version} - Local workbench
echo Keep this window open. Press Ctrl+C to stop.
echo.
set "OPEN=--open"
if /I "%~1"=="--no-open" set "OPEN="
"%~dp0runtime\node.exe" "%SPECMILL_APP%\dist-server\server\main.js" --data-dir "%SPECMILL_HOME%" --port %SPECMILL_PORT% %OPEN%
if errorlevel 1 (
  echo If SpecMill is already running, visit http://127.0.0.1:43147 in the same browser.
  pause
  exit /b 1
)
`);
  await textFile('specmill-cli.cmd', shell + String.raw`"%~dp0runtime\node.exe" "%~dp0cli.mjs" %*
exit /b %ERRORLEVEL%
`);
  await textFile('cli.mjs', String.raw`import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const split = process.argv.indexOf('--', 4);
const testArgs = split < 0 ? [] : process.argv.splice(split);
if (!process.argv.includes('--data-dir')) process.argv.push('--data-dir', process.env.SPECMILL_HOME);
if (!process.argv.includes('--server')) process.argv.push('--server', 'http://127.0.0.1:' + process.env.SPECMILL_PORT);
process.argv.push(...testArgs);
await import(pathToFileURL(join(process.env.SPECMILL_APP, 'dist-cli/cli/main.js')).href);
`);
  await textFile('使用说明.txt', '\ufeff' + String.raw`SpecMill ${version} · Windows x64

1. 解压后双击 Open-Workbench.cmd，保持启动窗口打开。浏览器会自动打开并登录。
   如果错过快捷登录，请访问 http://127.0.0.1:43147 ，使用窗口中的本次口令。按 Ctrl+C 停止。
2. 点击「打开示例项目」体验工作流，或者创建自己的项目。开发需要本机已安装 Git，仓库至少有一次提交。
   已有功能可以先确认需求，在分工页点「核验已有功能」，选择实现和测试文件，按提示运行测试并核对用例。
3. 先回答问题并确认标准，再分配任务。选择 Codex 或 Pi 会调用已有的本机 CLI 与模型，可能产生费用。
   没有配置模型时，可选择手动接手。不同任务的工作目录彼此独立，只应修改各自分配的文件。
4. 合并后检查差异，只在信任代码时运行测试。Java 项目需本机 Maven 和 JDK 11 或更高版本。npm 和 Python 项目需自备环境与依赖。
   Maven 用例失败时点「返修失败用例」，修正后重新合并、测试，再点「核对补测」。请逐条查看验收依据和建议回归的规则。
   Java 实现和测试都改过时，评审前可点「用旧版验证」。确认信任后，工作台在独立目录用当前测试检查旧代码。
5. 至少两位评审人独立检查后再核对意见。修正后重新测试。确认交付后可下载补丁，或明确选择应用到本机。
   核验已有功能时没有补丁。新建需求时可「沿用已交付需求」，在新提交上重跑旧用例，缺失或跳过会显示具体原因。
   在「项目文档」查看当前规格和版本记录。原项目需要自行提交，提交后点「重新核对」查看文件差异。
6. 需求页点击「复制交接」即可换一个 Agent。也可在本目录的 PowerShell 中运行 .\specmill-cli.cmd task list。
   每条需求的 NEXT.md 都包含实际数据目录、服务地址和后续命令。

数据在 %LOCALAPPDATA%\SpecMill-Studio ，与旧版分开。换版本之前请停止服务并保留整个数据目录和项目源码。
保持数据目录原路径，Git 工作目录引用本机路径。文档是生成输出，请在网页或 CLI 中更新记录。
内置 Node.js ${process.version}，许可见 runtime\LICENSE。前端依赖许可见 app\node_modules\specmill\dist\THIRD-PARTY-NOTICES.md。
完整说明见 app\node_modules\specmill\README.md。请勿分享本机口令、个人项目数据或 credentials。
`);
  const exe = join(runtime, 'node.exe');
  const check = run(exe, ['-e', 'const DB=require("better-sqlite3");const db=new DB(":memory:");console.log(db.prepare("select sqlite_version() v").get().v);db.close()'], join(directory, 'app'));
  const sums = [];
  for (const name of copied.sort()) sums.push(await digest(join(directory, name)) + '  ' + name);
  await textFile('SHA256SUMS', sums.join('\n') + '\n');
  // Use ZipFile with UTF-8 names and forward slashes even on .NET Framework.
  const ps = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const zip = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    'Add-Type -AssemblyName System.IO.Compression',
    '$dir = Join-Path (Get-Location) $env:STUDIO_WINDOWS_DIR',
    '$out = $dir + "-windows-x64.zip"',
    '$zip = [IO.Compression.ZipFile]::Open($out,[IO.Compression.ZipArchiveMode]::Create,[Text.Encoding]::UTF8)',
    'try { foreach ($path in [IO.Directory]::EnumerateFiles($dir,"*",[IO.SearchOption]::AllDirectories)) {' +
      '$name = $env:STUDIO_WINDOWS_DIR + $path.Substring($dir.Length).Replace([char]92,[char]47);' +
      '[void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$path,$name,[IO.Compression.CompressionLevel]::Optimal)' +
    '} } finally { $zip.Dispose() }',
    '$zip = [IO.Compression.ZipFile]::OpenRead($out)',
    'try { @($zip.Entries | Where-Object { $_.Name }).Count } finally { $zip.Dispose() }',
  ].join('; ');
  const count = Number(execFileSync(ps, ['-NoProfile', '-NonInteractive', '-Command', zip], { cwd: target,
    env: { ...process.env, STUDIO_WINDOWS_DIR: 'SpecMill-' + version }, encoding: 'utf8', timeout: 300000, windowsHide: true }).trim());
  if (count !== copied.length) throw Error('压缩前后文件数不同。');
  const hash = await digest(archive);
  await writeFile(archive + '.sha256', hash + '  SpecMill-' + version + '-windows-x64.zip\n', { flag: 'wx' });
  console.log(JSON.stringify({ version, archive, sha256: hash, tarball: expected, files: count, node: process.version,
    sqlite: check.trim(), launcher: join(directory, 'Open-Workbench.cmd') }));
} finally {
  const { rm } = await import('node:fs/promises');
  const actual = await realpath(staging);
  if (dirname(actual) === await realpath(tmpdir()) && /^specmill-win-package-[a-z0-9]+$/i.test(relative(dirname(actual), actual))) {
    await rm(actual, { recursive: true, force: true, maxRetries: 4 });
  }
}
