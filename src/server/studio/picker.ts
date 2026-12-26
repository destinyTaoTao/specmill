import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { requireThat, StudioError } from './validation.js';

const script = [
  '$ErrorActionPreference = "Stop"',
  'Add-Type -AssemblyName System.Windows.Forms',
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  '$picker = New-Object System.Windows.Forms.FolderBrowserDialog',
  '$picker.ShowNewFolderButton = $false',
  '$picker.Description = "SpecMill - Choose a local Git repository"',
  'try { if ($picker.ShowDialog() -eq "OK") { [Console]::WriteLine($picker.SelectedPath) } } finally { $picker.Dispose() }',
].join('\n');
export async function pickDirectory() {
  requireThat(process.platform === 'win32' && process.env.SystemRoot, 'NO_PICKER', '请直接粘贴目录的绝对路径。');
  try {
    const { stdout } = await promisify(execFile)(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', script],
      { encoding: 'utf8', windowsHide: true, timeout: 120000, maxBuffer: 4096 });
    return { path: stdout.trim() };
  } catch { throw new StudioError('NO_PICKER', '没有选中项目。可以直接粘贴路径。'); }
}
