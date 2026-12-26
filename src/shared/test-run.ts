import { createHash } from 'node:crypto';

export function startRequestId(requestId: string) {
  return 'test-' + createHash('sha256').update(requestId).digest('hex');
}

export const testRunners = ['node', 'npm', 'python', 'vitest', 'playwright', 'other'] as const;
export type TestCommand = {
  runner: typeof testRunners[number];
  commandSha256: string;
  nodeVersion: string;
  platform: string;
};

export type TestRunStart = TestCommand & { changeId: string; baselineId: string; requestId: string };
export type TestCapture = TestCommand & {
  observationId: string;
  beforeHead: string;
  observedAt: string;
  durationMs: number;
  reportSha256: string;
};
