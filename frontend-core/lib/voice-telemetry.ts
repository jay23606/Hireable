'use client';

export const SUPPORTED_VOICE_LOCALES = ['en-IN', 'en-US', 'en-GB', 'en-AU'] as const;
export type SupportedVoiceLocale = (typeof SUPPORTED_VOICE_LOCALES)[number];

export const DEFAULT_VOICE_LOCALE: SupportedVoiceLocale = 'en-IN';
export const DEFAULT_SPEECH_RATE = 0.96;
export const MIN_SPEECH_RATE = 0.6;
export const MAX_SPEECH_RATE = 1.6;
export const MAX_VOICE_KEYTERMS = 50;
export const MAX_KEYTERM_LENGTH = 64;

export const CURRENCY_KEYTERMS = [
  'INR',
  'rupee',
  'rupees',
  'lakh',
  'lakhs',
  'crore',
  'crores',
  'CTC',
  'LPA',
] as const;

export interface SpeechSynthesisVoiceLike {
  name: string;
  lang: string;
}

export type VoiceLatencyStage =
  | 'last_voiced'
  | 'final_transcript'
  | 'first_token'
  | 'first_tts'
  | 'first_playback'
  | 'interruption_started'
  | 'silence_confirmed';

export interface VoiceLatencyMarks {
  lastVoicedMs?: number;
  finalTranscriptMs?: number;
  firstTokenMs?: number;
  firstTtsMs?: number;
  firstPlaybackMs?: number;
  interruptionStartedMs?: number;
  silenceConfirmedMs?: number;
}

export interface VoiceLatencyMetrics {
  sttFinalizeMs: number | null;
  llmFirstTokenMs: number | null;
  ttsFirstChunkMs: number | null;
  playbackStartMs: number | null;
  endToEndResponseMs: number | null;
  interruptionToSilenceMs: number | null;
}

export interface VoiceLatencySnapshot {
  turnId: number;
  marks: VoiceLatencyMarks;
  metrics: VoiceLatencyMetrics;
}

const BCP47_LOCALE_RE = /^([a-z]{2})(?:-([a-z]{2}))?$/i;

function normalizeLocaleTag(value: string): string | null {
  const trimmed = value.trim().replace(/_/g, '-');
  const match = BCP47_LOCALE_RE.exec(trimmed);
  if (!match) return null;
  const lang = match[1].toLowerCase();
  const region = match[2] ? match[2].toUpperCase() : null;
  return region ? `${lang}-${region}` : lang;
}

export function resolveVoiceLocale(
  requested?: string | null,
  browserLocale?: string | null
): string {
  if (requested && requested.trim()) {
    const normalized = normalizeLocaleTag(requested);
    if (normalized) {
      const exact = SUPPORTED_VOICE_LOCALES.find(
        (loc) => loc.toLowerCase() === normalized.toLowerCase()
      );
      if (exact) return exact;
      if (normalized.startsWith('en')) return normalized;
    }
  }

  if (browserLocale && browserLocale.trim()) {
    const normalizedBrowser = normalizeLocaleTag(browserLocale);
    if (normalizedBrowser) {
      const exact = SUPPORTED_VOICE_LOCALES.find(
        (loc) => loc.toLowerCase() === normalizedBrowser.toLowerCase()
      );
      if (exact) return exact;
      if (normalizedBrowser.startsWith('en-')) return normalizedBrowser;
    }
  }

  return DEFAULT_VOICE_LOCALE;
}

export function clampSpeechRate(rate?: number): number {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) {
    return DEFAULT_SPEECH_RATE;
  }
  return Number(Math.min(MAX_SPEECH_RATE, Math.max(MIN_SPEECH_RATE, rate)).toFixed(2));
}

export interface VoiceKeytermsInput {
  targetRole?: string | null;
  topics?: ReadonlyArray<string>;
  candidateName?: string | null;
  extraTerms?: ReadonlyArray<string>;
}

export function buildVoiceKeyterms(input: VoiceKeytermsInput): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];

  const pushTerm = (raw: string | null | undefined) => {
    if (!raw) return;
    const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, MAX_KEYTERM_LENGTH);
    if (cleaned.length < 2) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key) || terms.length >= MAX_VOICE_KEYTERMS) return;
    seen.add(key);
    terms.push(cleaned);
  };

  for (const term of CURRENCY_KEYTERMS) {
    pushTerm(term);
  }

  if (input.candidateName) {
    pushTerm(input.candidateName);
    for (const part of input.candidateName.split(/\s+/)) {
      pushTerm(part);
    }
  }

  if (input.targetRole) {
    pushTerm(input.targetRole);
    for (const token of input.targetRole.split(/[\s,/()-]+/)) {
      pushTerm(token);
    }
  }

  for (const topic of input.topics ?? []) {
    pushTerm(topic);
  }

  for (const extra of input.extraTerms ?? []) {
    pushTerm(extra);
  }

  return terms;
}

const PREFERRED_VOICE_HINTS: ReadonlyArray<string> = [
  'natural',
  'neural',
  'rishi',
  'veena',
  'neerja',
  'prabhat',
  'heera',
  'lekha',
  'google',
  'samantha',
  'karen',
  'daniel',
  'victoria',
  'serena',
  'alex',
];

export function selectPreferredVoice<T extends SpeechSynthesisVoiceLike>(
  voices: ReadonlyArray<T>,
  locale: string,
  voiceName?: string | null
): T | undefined {
  if (voices.length === 0) return undefined;

  if (voiceName && voiceName.trim()) {
    const wanted = voiceName.trim().toLowerCase();
    const explicit = voices.find((v) => v.name.toLowerCase() === wanted);
    if (explicit) return explicit;
  }

  const normalizedLocale = locale.toLowerCase();
  const baseLang = normalizedLocale.split('-')[0];

  const exactLocaleVoices = voices.filter(
    (v) => v.lang.replace(/_/g, '-').toLowerCase() === normalizedLocale
  );
  const rankVoice = (pool: ReadonlyArray<T>): T | undefined => {
    if (pool.length === 0) return undefined;
    for (const hint of PREFERRED_VOICE_HINTS) {
      const matched = pool.find((v) => v.name.toLowerCase().includes(hint));
      if (matched) return matched;
    }
    return pool.find((v) => !v.name.toLowerCase().includes('compact')) ?? pool[0];
  };

  const exactMatch = rankVoice(exactLocaleVoices);
  if (exactMatch) return exactMatch;

  const sameLangVoices = voices.filter((v) =>
    v.lang.replace(/_/g, '-').toLowerCase().startsWith(baseLang)
  );
  return rankVoice(sameLangVoices);
}

function diffMs(start?: number, end?: number): number | null {
  if (
    typeof start !== 'number' ||
    typeof end !== 'number' ||
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    end < start
  ) {
    return null;
  }
  return Number((end - start).toFixed(2));
}

function defaultMonotonicNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

const STAGE_TO_KEY: Record<VoiceLatencyStage, keyof VoiceLatencyMarks> = {
  last_voiced: 'lastVoicedMs',
  final_transcript: 'finalTranscriptMs',
  first_token: 'firstTokenMs',
  first_tts: 'firstTtsMs',
  first_playback: 'firstPlaybackMs',
  interruption_started: 'interruptionStartedMs',
  silence_confirmed: 'silenceConfirmedMs',
};

export function computeVoiceLatencyMetrics(marks: VoiceLatencyMarks): VoiceLatencyMetrics {
  return {
    sttFinalizeMs: diffMs(marks.lastVoicedMs, marks.finalTranscriptMs),
    llmFirstTokenMs: diffMs(marks.finalTranscriptMs, marks.firstTokenMs),
    ttsFirstChunkMs: diffMs(marks.firstTokenMs ?? marks.finalTranscriptMs, marks.firstTtsMs),
    playbackStartMs: diffMs(
      marks.firstTtsMs ?? marks.firstTokenMs ?? marks.finalTranscriptMs,
      marks.firstPlaybackMs
    ),
    endToEndResponseMs: diffMs(marks.lastVoicedMs, marks.firstPlaybackMs),
    interruptionToSilenceMs: diffMs(marks.interruptionStartedMs, marks.silenceConfirmedMs),
  };
}

export class VoiceLatencyTracker {
  private readonly nowFn: () => number;
  private readonly maxHistory: number;
  private turnId = 1;
  private marks: VoiceLatencyMarks = {};
  private history: VoiceLatencySnapshot[] = [];

  constructor(options?: { nowFn?: () => number; maxHistory?: number }) {
    this.nowFn = options?.nowFn ?? defaultMonotonicNow;
    this.maxHistory = options?.maxHistory ?? 50;
  }

  public startTurn(turnId?: number): number {
    this.turnId = typeof turnId === 'number' && Number.isFinite(turnId) ? turnId : this.turnId + 1;
    this.marks = {};
    return this.turnId;
  }

  public mark(stage: VoiceLatencyStage, explicitMs?: number): number {
    const value =
      typeof explicitMs === 'number' && Number.isFinite(explicitMs)
        ? explicitMs
        : this.nowFn();
    const key = STAGE_TO_KEY[stage];
    this.marks = {
      ...this.marks,
      [key]: Number(Math.max(0, value).toFixed(2)),
    };
    return this.marks[key] ?? 0;
  }

  public getMarks(): VoiceLatencyMarks {
    return { ...this.marks };
  }

  public getMetrics(): VoiceLatencyMetrics {
    return computeVoiceLatencyMetrics(this.marks);
  }

  public snapshot(): VoiceLatencySnapshot {
    return {
      turnId: this.turnId,
      marks: this.getMarks(),
      metrics: this.getMetrics(),
    };
  }

  public commitTurn(): VoiceLatencySnapshot {
    const snap = this.snapshot();
    this.history = [...this.history, snap].slice(-this.maxHistory);
    return snap;
  }

  public getHistory(): VoiceLatencySnapshot[] {
    return this.history.map((item) => ({
      turnId: item.turnId,
      marks: { ...item.marks },
      metrics: { ...item.metrics },
    }));
  }

  public reset(): void {
    this.turnId = 1;
    this.marks = {};
    this.history = [];
  }
}
