// lib/types.ts — shared types across API and frontend

export type TestStatus = 'idle' | 'running' | 'pass' | 'fail' | 'skipped';
export type RunStatus = 'pending' | 'running' | 'complete' | 'error';
export type SuiteFilter = 'all' | 'payin' | 'payout' | 'kyc' | '3ds';
export type VideoMode = 'always' | 'failures' | 'off';

export interface TestDefinition {
  id: string;
  name: string;
  tag: string;
  suite: SuiteFilter;
}

export interface TestResult {
  id: string;
  name: string;
  tag: string;
  status: TestStatus;
  durationMs?: number;
  error?: string;
  driveLink?: string;      // Google Drive webViewLink for video
  driveFileId?: string;    // Drive file ID for embedding
}

export interface RunConfig {
  appUrl: string;
  suite: SuiteFilter;
  videoMode: VideoMode;
  siteUser?: string;
  sitePassword?: string;
}

export interface RunResult {
  runId: string;
  status: RunStatus;
  config: RunConfig;
  results: TestResult[];
  startedAt: string;
  completedAt?: string;
  totalMs?: number;
  passed: number;
  failed: number;
  driveFolderLink?: string;  // link to the dated run folder in Drive
}

// SSE event types streamed from /api/run
export type SSEEvent =
  | { type: 'run_start';    runId: string; total: number }
  | { type: 'test_start';   testId: string; name: string }
  | { type: 'log';          testId?: string; message: string; level: 'info' | 'pass' | 'fail' | 'warn' | 'dim' }
  | { type: 'test_end';     result: TestResult }
  | { type: 'run_end';      summary: RunResult }
  | { type: 'error';        message: string };

export const ALL_TESTS: TestDefinition[] = [
  { id: 't1', name: 'Visa success (US · 4000020000000000)',    tag: 'card',   suite: 'payin'  },
  { id: 't2', name: 'Visa failed — amount=101 trigger',        tag: 'card',   suite: 'payin'  },
  { id: 't3', name: 'Mastercard 3DS2 challenge + auth',        tag: '3DS',    suite: '3ds'    },
  { id: 't4', name: 'Visa 3DS2 challenge · Checkout1!',        tag: '3DS',    suite: '3ds'    },
  { id: 't5', name: 'Payout card · 4000 0566 5566 5556',       tag: 'payout', suite: 'payout' },
  { id: 't6', name: 'Payout page status → COMPLETED',          tag: 'payout', suite: 'payout' },
  { id: 't7', name: 'Create customer + Tier 1 KYC',            tag: 'KYC',    suite: 'kyc'    },
  { id: 't8', name: 'Payment page expired state',              tag: 'card',   suite: 'payin'  },
];
