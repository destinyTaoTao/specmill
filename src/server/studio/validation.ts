import type { Engine, Priority, Requirement, Stage, Ticket, Worker } from '../../shared/studio.js';
import { criteriaLimit, priorities } from '../../shared/studio.js';

export class StudioError extends Error {
  constructor(public code: string, message: string, public status = 409) { super(message); }
}
export function requireThat(check: unknown, code: string, message: string, status = 409): asserts check {
  if (!check) throw new StudioError(code, message, status);
}
export type Input = Record<string, unknown>;
export function object(input: unknown): Input {
  requireThat(input && typeof input === 'object' && !Array.isArray(input) && !Buffer.isBuffer(input),
    'INVALID_INPUT', '请提交有效的记录。', 400);
  return input as Input;
}
export function field(value: unknown, name: string, max = 6000, required = true) {
  if (value === undefined && !required) return '';
  requireThat(typeof value === 'string' && !value.includes('\0') && value.length <= max && (!required || value.trim()),
    'INVALID_INPUT', name + (required ? '不能为空，' : '') + '最多 ' + max + ' 个字。', 400);
  return value.trim();
}
export function list(value: unknown, name: string, max: number, min = 0): unknown[] {
  requireThat(Array.isArray(value) && value.length >= min && value.length <= max, 'INVALID_INPUT',
    name + '需要 ' + min + ' 到 ' + max + ' 项。', 400);
  return value;
}
export function engine(value: unknown): Engine {
  requireThat(value === 'codex' || value === 'pi', 'INVALID_INPUT', '请选择 Codex 或 Pi。', 400);
  return value;
}
export function worker(value: unknown): Worker {
  return value === 'manual' ? 'manual' : engine(value);
}
export function priority(value: unknown): Priority {
  if (value === undefined) return 'normal';
  requireThat(typeof value === 'string' && Object.hasOwn(priorities, value), 'INVALID_INPUT', '请选择优先级。', 400);
  return value as Priority;
}
export function requirement(data: Input): Requirement {
  return {
    goal: field(data.goal, '目标', 6000, false),
    scope: field(data.scope, '范围', 6000, false),
    criteria: list(data.criteria, '验收标准', criteriaLimit).map(c => field(c, '验收标准', 1000)),
    questions: list(data.questions, '待澄清问题', 20).map(item => {
      const question = object(item);
      return { prompt: field(question.prompt, '问题', 1000), answer: field(question.answer, '回答', 2000, false) };
    }),
  };
}
export function atStage(issue: Ticket, ...stages: Stage[]) {
  requireThat(stages.includes(issue.stage), 'WRONG_STAGE', '当前步骤不能执行此操作，请查看最新进度。');
}
export function checkVersion(record: { version: number }, input: Input) {
  requireThat(record.version === input.expectedVersion, 'STALE_VERSION', '进度已更新，请刷新后核对再操作。');
}
export function messageOf(error: unknown) {
  return error instanceof StudioError ? error.message : '任务执行中断，请检查本地运行环境和目录权限后重试。';
}
