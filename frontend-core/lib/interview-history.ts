import type {
  DisputedFact,
  DisputedFactKind,
  DisputedFactResolution,
  TranscriptAlternative,
  TranscriptCorrection,
  TranscriptCorrectionSource,
} from '@/types';

export type InterviewTranscriptSpeaker = 'interviewer' | 'student';

export interface InterviewTranscriptTurn {
  id: string;
  speaker: InterviewTranscriptSpeaker;
  text: string;
  timestampSeconds: number | null;
  rawSttText?: string;
  correctedText?: string;
  sttConfidence?: number;
  sttAlternatives?: TranscriptAlternative[];
  sttProvider?: string;
  inaudible?: boolean;
  correction?: TranscriptCorrection;
  disputedFacts?: DisputedFact[];
  markingDeferred?: boolean;
}

type UnknownRecord = Record<string, unknown>;

export function isInterviewRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseInterviewRecord(value: unknown): UnknownRecord {
  if (isInterviewRecord(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return isInterviewRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function isInterviewSessionCompleted(session: {
  status?: unknown;
  completed_at?: unknown;
  result?: unknown;
}): boolean {
  const status = typeof session.status === 'string' ? session.status.trim().toLowerCase() : '';
  if (['abandoned', 'cancelled', 'canceled', 'failed'].includes(status)) return false;

  const result = parseInterviewRecord(session.result);
  const resultStatus = typeof result.session_status === 'string'
    ? result.session_status.trim().toLowerCase()
    : '';
  if (
    ['abandoned', 'cancelled', 'canceled', 'failed'].includes(resultStatus)
    || result.is_abandoned === true
  ) {
    return false;
  }
  if (['completed', 'complete', 'finished'].includes(status)) return true;
  if (typeof session.completed_at === 'string' && session.completed_at.trim()) return true;
  return ['completed', 'complete', 'finished'].includes(resultStatus)
    || typeof result.interview_score === 'number'
    || typeof result.finalScore === 'number';
}

function readText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function readTimestampSeconds(value: UnknownRecord): number | null {
  const raw = value.timestamp_sec ?? value.timestampSeconds ?? value.timestamp ?? value.time;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  return raw > 100_000_000_000 ? raw / 1000 : raw;
}

const CORRECTION_SOURCES: ReadonlySet<string> = new Set<TranscriptCorrectionSource>([
  'candidate_clarification',
  'interviewer_check',
  'reviewer',
  'system',
]);

const DISPUTED_FACT_KINDS: ReadonlySet<string> = new Set<DisputedFactKind>([
  'number',
  'inaudible',
  'stt_mismatch',
  'clarification_needed',
]);

const DISPUTED_FACT_RESOLUTIONS: ReadonlySet<string> = new Set<DisputedFactResolution>([
  'deferred',
  'corrected',
  'confirmed',
]);

function readConfidence(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  if (value < 0 || value > 1) return undefined;
  return value;
}

function readAlternatives(value: unknown): TranscriptAlternative[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const parsed: TranscriptAlternative[] = [];
  for (const item of value) {
    if (!isInterviewRecord(item)) continue;
    const text = readText(item.text);
    if (!text) continue;
    const confidence = readConfidence(item.confidence);
    parsed.push(confidence !== undefined ? { text, confidence } : { text });
  }
  return parsed.length > 0 ? parsed : undefined;
}

function readCorrection(value: unknown): TranscriptCorrection | undefined {
  if (!isInterviewRecord(value)) return undefined;
  const originalText = readText(value.originalText ?? value.original_text);
  const correctedText = readText(value.correctedText ?? value.corrected_text);
  const sourceRaw = readText(value.source);
  if (!originalText || !correctedText || !CORRECTION_SOURCES.has(sourceRaw)) return undefined;
  const reason = readText(value.reason);
  const correction: TranscriptCorrection = {
    originalText,
    correctedText,
    source: sourceRaw as TranscriptCorrectionSource,
  };
  if (reason) correction.reason = reason;
  if (typeof value.verified === 'boolean') correction.verified = value.verified;
  return correction;
}

function readDisputedFacts(value: unknown): DisputedFact[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const parsed: DisputedFact[] = [];
  for (const item of value) {
    if (!isInterviewRecord(item)) continue;
    const claim = readText(item.claim);
    const kindRaw = readText(item.kind);
    if (!claim || !DISPUTED_FACT_KINDS.has(kindRaw)) continue;
    const resolutionRaw = readText(item.resolution);
    const resolution: DisputedFactResolution = DISPUTED_FACT_RESOLUTIONS.has(resolutionRaw)
      ? (resolutionRaw as DisputedFactResolution)
      : 'deferred';
    const rawHeard = readText(item.rawHeard ?? item.raw_heard);
    const reason = readText(item.reason);
    const alternatives = Array.isArray(item.alternatives)
      ? item.alternatives.filter((alt): alt is string => typeof alt === 'string' && Boolean(alt.trim()))
      : [];
    const fact: DisputedFact = {
      claim,
      kind: kindRaw as DisputedFactKind,
      resolution,
    };
    if (rawHeard) fact.rawHeard = rawHeard;
    if (alternatives.length > 0) fact.alternatives = alternatives;
    if (reason) fact.reason = reason;
    parsed.push(fact);
  }
  return parsed.length > 0 ? parsed : undefined;
}

export function normalizeInterviewTranscript(value: unknown): InterviewTranscriptTurn[] {
  const parsed = typeof value === 'string'
    ? (() => {
        try {
          return JSON.parse(value) as unknown;
        } catch {
          return [];
        }
      })()
    : value;
  if (!Array.isArray(parsed)) return [];

  const turns = parsed.flatMap((item, index): InterviewTranscriptTurn[] => {
    if (!isInterviewRecord(item)) return [];
    const text = readText(item.text ?? item.message ?? item.content);
    if (!text) return [];
    const speakerValue = readText(item.speaker ?? item.role).toLowerCase();
    const speaker: InterviewTranscriptSpeaker = ['student', 'candidate', 'user'].includes(speakerValue)
      ? 'student'
      : 'interviewer';
    const turn: InterviewTranscriptTurn = {
      id: readText(item.id) || readText(item.turn_id) || `turn-${index + 1}`,
      speaker,
      text,
      timestampSeconds: readTimestampSeconds(item),
    };
    const rawSttText = readText(item.rawSttText ?? item.raw_stt_text);
    const correctedText = readText(item.correctedText ?? item.corrected_text);
    const sttConfidence = readConfidence(item.sttConfidence ?? item.stt_confidence);
    const sttAlternatives = readAlternatives(item.sttAlternatives ?? item.stt_alternatives);
    const sttProvider = readText(item.sttProvider ?? item.stt_provider);
    const correction = readCorrection(item.correction);
    const disputedFacts = readDisputedFacts(item.disputedFacts ?? item.disputed_facts);
    if (rawSttText) turn.rawSttText = rawSttText;
    if (correctedText) turn.correctedText = correctedText;
    if (sttConfidence !== undefined) turn.sttConfidence = sttConfidence;
    if (sttAlternatives) turn.sttAlternatives = sttAlternatives;
    if (sttProvider) turn.sttProvider = sttProvider;
    if (item.inaudible === true) turn.inaudible = true;
    if (correction) turn.correction = correction;
    if (disputedFacts) turn.disputedFacts = disputedFacts;
    if (item.markingDeferred === true || item.marking_deferred === true) turn.markingDeferred = true;
    return [turn];
  });

  const firstEpoch = turns.find((turn) => turn.timestampSeconds !== null && turn.timestampSeconds > 100_000_000)?.timestampSeconds;
  if (firstEpoch === undefined || firstEpoch === null) return turns;
  return turns.map((turn) => ({
    ...turn,
    timestampSeconds: turn.timestampSeconds === null ? null : Math.max(0, turn.timestampSeconds - firstEpoch),
  }));
}

export function readInterviewStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
    : [];
}
