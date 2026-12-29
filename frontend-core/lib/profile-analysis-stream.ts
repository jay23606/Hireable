export const ANALYSIS_PILLAR_KEYS = [
  'resume',
  'github',
  'leetcode',
  'linkedin',
  'projects',
  'mock_interview',
] as const;

export type AnalysisPillarKey = (typeof ANALYSIS_PILLAR_KEYS)[number];

export type AnalysisStageKey =
  | 'preparing'
  | 'analyzing'
  | 'persisting'
  | 'complete'
  | 'cancelled'
  | 'error';

export type AnalysisPillarStatus =
  | 'idle'
  | 'queued'
  | 'running'
  | 'completed'
  | 'skipped'
  | 'error'
  | 'cancelled';

export interface AnalysisPillarState {
  status: AnalysisPillarStatus;
  score: number | null;
  error: string | null;
  durationMs: number | null;
  message: string | null;
}

export type AnalysisPillarsMap = Record<AnalysisPillarKey, AnalysisPillarState>;

export type ProfileAnalysisStreamEvent =
  | {
      type: 'started';
      stage: 'preparing' | 'analyzing';
      message: string;
      pillars: AnalysisPillarsMap;
    }
  | {
      type: 'stage';
      stage: AnalysisStageKey;
      message: string;
    }
  | {
      type: 'pillar';
      pillar: AnalysisPillarKey;
      status: AnalysisPillarStatus;
      score: number | null;
      error: string | null;
      durationMs: number | null;
      message: string | null;
      review?: Record<string, unknown> | null;
    }
  | {
      type: 'complete';
      message: string;
      payload: Record<string, unknown>;
    }
  | {
      type: 'cancelled';
      message: string;
    }
  | {
      type: 'error';
      error: string;
      code: string;
    };

export const ANALYSIS_PILLAR_LABELS: Record<AnalysisPillarKey, string> = {
  resume: 'Resume',
  github: 'GitHub',
  leetcode: 'LeetCode',
  linkedin: 'LinkedIn',
  projects: 'Projects',
  mock_interview: 'Mock Interview',
};

const PILLAR_KEY_SET: ReadonlySet<string> = new Set(ANALYSIS_PILLAR_KEYS);
const STAGE_KEY_SET: ReadonlySet<string> = new Set([
  'preparing',
  'analyzing',
  'persisting',
  'complete',
  'cancelled',
  'error',
]);
const PILLAR_STATUS_SET: ReadonlySet<string> = new Set([
  'idle',
  'queued',
  'running',
  'completed',
  'skipped',
  'error',
  'cancelled',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isAnalysisPillarKey(value: unknown): value is AnalysisPillarKey {
  return typeof value === 'string' && PILLAR_KEY_SET.has(value);
}

export function isAnalysisStageKey(value: unknown): value is AnalysisStageKey {
  return typeof value === 'string' && STAGE_KEY_SET.has(value);
}

export function isAnalysisPillarStatus(value: unknown): value is AnalysisPillarStatus {
  return typeof value === 'string' && PILLAR_STATUS_SET.has(value);
}

function isAnalysisPillarState(value: unknown): value is AnalysisPillarState {
  if (!isPlainObject(value)) return false;
  return (
    isAnalysisPillarStatus(value.status) &&
    (value.score === null || (typeof value.score === 'number' && Number.isFinite(value.score))) &&
    (value.error === null || typeof value.error === 'string') &&
    (value.durationMs === null || (typeof value.durationMs === 'number' && Number.isFinite(value.durationMs))) &&
    (value.message === null || typeof value.message === 'string')
  );
}

export function createIdlePillarState(status: AnalysisPillarStatus = 'idle', message: string | null = null): AnalysisPillarState {
  return {
    status,
    score: null,
    error: null,
    durationMs: null,
    message,
  };
}

export function createInitialPillarsState(): AnalysisPillarsMap {
  return {
    resume: createIdlePillarState('idle'),
    github: createIdlePillarState('idle'),
    leetcode: createIdlePillarState('idle'),
    linkedin: createIdlePillarState('idle'),
    projects: createIdlePillarState('idle'),
    mock_interview: createIdlePillarState('idle'),
  };
}

export function isProfileAnalysisStreamEvent(value: unknown): value is ProfileAnalysisStreamEvent {
  if (!isPlainObject(value) || typeof value.type !== 'string') return false;

  switch (value.type) {
    case 'started': {
      if ((value.stage !== 'preparing' && value.stage !== 'analyzing') || typeof value.message !== 'string') {
        return false;
      }
      if (!isPlainObject(value.pillars)) return false;
      return ANALYSIS_PILLAR_KEYS.every((key) => isAnalysisPillarState(value.pillars && (value.pillars as Record<string, unknown>)[key]));
    }
    case 'stage':
      return isAnalysisStageKey(value.stage) && typeof value.message === 'string';
    case 'pillar':
      return (
        isAnalysisPillarKey(value.pillar) &&
        isAnalysisPillarStatus(value.status) &&
        (value.score === null || (typeof value.score === 'number' && Number.isFinite(value.score))) &&
        (value.error === null || typeof value.error === 'string') &&
        (value.durationMs === null || (typeof value.durationMs === 'number' && Number.isFinite(value.durationMs))) &&
        (value.message === null || typeof value.message === 'string') &&
        (value.review === undefined || value.review === null || isPlainObject(value.review))
      );
    case 'complete':
      return typeof value.message === 'string' && isPlainObject(value.payload);
    case 'cancelled':
      return typeof value.message === 'string';
    case 'error':
      return typeof value.error === 'string' && typeof value.code === 'string';
    default:
      return false;
  }
}

export function parseNdjsonLines(buffer: string): {
  events: ProfileAnalysisStreamEvent[];
  rest: string;
  errors: string[];
} {
  const parts = buffer.split('\n');
  const rest = parts.pop() ?? '';
  const events: ProfileAnalysisStreamEvent[] = [];
  const errors: string[] = [];

  for (const rawLine of parts) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (isProfileAnalysisStreamEvent(parsed)) {
        events.push(parsed);
      } else {
        errors.push(`Invalid analysis stream event payload: ${line.slice(0, 120)}`);
      }
    } catch {
      errors.push(`Malformed JSON in analysis stream: ${line.slice(0, 120)}`);
    }
  }

  return { events, rest, errors };
}

export function isStreamRequested(
  request?: Request,
  bodyData?: Record<string, unknown> | null,
): boolean {
  const accept = request?.headers.get('accept') ?? '';
  return accept.includes('application/x-ndjson') || bodyData?.stream === true;
}

export function encodeNdjsonEvent(event: ProfileAnalysisStreamEvent): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(event)}\n`);
}
