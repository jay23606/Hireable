import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CURRENCY_KEYTERMS,
  VoiceLatencyTracker,
  buildVoiceKeyterms,
  clampSpeechRate,
  computeVoiceLatencyMetrics,
  resolveVoiceLocale,
  selectPreferredVoice,
} from '@/lib/voice-telemetry';
import {
  BrowserSpeechRecognizer,
  BrowserSpeechSynthesizer,
} from '@/lib/voice-speech-engine';

describe('voice telemetry and locale helpers (H-098 / #113)', () => {
  it('computes monotonic stage deltas safely and handles missing/inverted marks', () => {
    let clock = 100;
    const tracker = new VoiceLatencyTracker({ nowFn: () => clock });

    tracker.mark('last_voiced');
    clock = 320;
    tracker.mark('final_transcript');
    clock = 680;
    tracker.mark('first_token');
    clock = 910;
    tracker.mark('first_tts');
    clock = 1060;
    tracker.mark('first_playback');
    clock = 1500;
    tracker.mark('interruption_started');
    clock = 1625;
    tracker.mark('silence_confirmed');

    const snapshot = tracker.commitTurn();
    expect(snapshot.metrics).toEqual({
      sttFinalizeMs: 220,
      llmFirstTokenMs: 360,
      ttsFirstChunkMs: 230,
      playbackStartMs: 150,
      endToEndResponseMs: 960,
      interruptionToSilenceMs: 125,
    });
    expect(tracker.getHistory()).toHaveLength(1);

    // Inverted timestamps return null instead of negative latency
    const inverted = computeVoiceLatencyMetrics({
      lastVoicedMs: 500,
      finalTranscriptMs: 300,
      interruptionStartedMs: 900,
      silenceConfirmedMs: 800,
    });
    expect(inverted.sttFinalizeMs).toBeNull();
    expect(inverted.interruptionToSilenceMs).toBeNull();
  });

  it('defaults to en-IN, honors explicit locale/browser locale, clamps speech rate, and builds keyterms', () => {
    expect(resolveVoiceLocale(undefined, 'fr-FR')).toBe('en-IN');
    expect(resolveVoiceLocale('en_us', 'en-IN')).toBe('en-US');
    expect(resolveVoiceLocale(undefined, 'en-GB')).toBe('en-GB');
    expect(resolveVoiceLocale('invalid-locale-!!!', 'ja-JP')).toBe('en-IN');

    expect(clampSpeechRate(0.2)).toBe(0.6);
    expect(clampSpeechRate(2.5)).toBe(1.6);
    expect(clampSpeechRate(1.15)).toBe(1.15);
    expect(clampSpeechRate(Number.NaN)).toBe(0.96);

    const terms = buildVoiceKeyterms({
      targetRole: 'Staff Backend Engineer',
      candidateName: 'Priya Nair',
      topics: ['PostgreSQL', 'Redis'],
      extraTerms: ['INR', 'Kubernetes', '  '],
    });
    for (const currencyTerm of CURRENCY_KEYTERMS) {
      expect(terms).toContain(currencyTerm);
    }
    expect(terms).toContain('Priya Nair');
    expect(terms).toContain('Staff Backend Engineer');
    expect(terms).toContain('PostgreSQL');
    expect(terms).toContain('Kubernetes');
    expect(new Set(terms.map((t) => t.toLowerCase())).size).toBe(terms.length);
  });

  it('selects explicit voice, exact en-IN locale voice, or language fallback', () => {
    const voices = [
      { name: 'Google US English', lang: 'en-US' },
      { name: 'Rishi', lang: 'en-IN' },
      { name: 'Neerja Natural', lang: 'en-IN' },
    ];
    expect(selectPreferredVoice(voices, 'en-IN')?.name).toBe('Neerja Natural');
    expect(selectPreferredVoice(voices, 'en-IN', 'Rishi')?.name).toBe('Rishi');
    expect(selectPreferredVoice(voices, 'en-US')?.name).toBe('Google US English');
    expect(selectPreferredVoice([], 'en-IN')).toBeUndefined();
  });
});

describe('BrowserSpeechSynthesizer and BrowserSpeechRecognizer config (H-098 / #113)', () => {
  const originalSpeechSynthesis = window.speechSynthesis;
  const originalUtterance = globalThis.SpeechSynthesisUtterance;
  const windowRecord = window as unknown as Record<string, unknown>;
  const originalRecognition = windowRecord.SpeechRecognition;

  let spokenUtterances: Array<{ lang: string; rate: number; voice: { name: string; lang: string } | null }> = [];
  let createdRecognizer: { lang: string; maxAlternatives: number; start: () => void; stop: () => void; abort: () => void } | null = null;

  beforeEach(() => {
    spokenUtterances = [];
    createdRecognizer = null;

    class MockUtterance {
      public lang = '';
      public rate = 1;
      public pitch = 1;
      public voice: { name: string; lang: string } | null = null;
      public onstart: (() => void) | null = null;
      public onend: (() => void) | null = null;
      public onerror: ((event: { error: string }) => void) | null = null;
      constructor(public text: string) {}
    }
    globalThis.SpeechSynthesisUtterance = MockUtterance as unknown as typeof SpeechSynthesisUtterance;

    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        paused: false,
        onvoiceschanged: null,
        getVoices: () => [
          { name: 'Google US English', lang: 'en-US' },
          { name: 'Rishi', lang: 'en-IN' },
        ],
        cancel: vi.fn(),
        resume: vi.fn(),
        speak: vi.fn((utt: MockUtterance) => {
          spokenUtterances.push({ lang: utt.lang, rate: utt.rate, voice: utt.voice });
          utt.onstart?.();
        }),
      },
    });

    class MockRecognition {
      public continuous = false;
      public interimResults = false;
      public maxAlternatives = 1;
      public lang = '';
      public onresult: ((event: unknown) => void) | null = null;
      public onerror: ((event: { error: string }) => void) | null = null;
      public onend: (() => void) | null = null;
      public start = vi.fn();
      public stop = vi.fn();
      public abort = vi.fn();
      constructor() {
        createdRecognizer = this;
      }
    }
    windowRecord.SpeechRecognition = MockRecognition;
  });

  afterEach(() => {
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: originalSpeechSynthesis,
    });
    globalThis.SpeechSynthesisUtterance = originalUtterance;
    windowRecord.SpeechRecognition = originalRecognition;
  });

  it('uses configured locale, voice, speed, and reports interruption via stop()', () => {
    const synth = new BrowserSpeechSynthesizer({
      locale: 'en-IN',
      rate: 1.2,
      voiceName: 'Rishi',
    });
    synth.speak('Tell me about your CTC expectations in INR.');

    expect(spokenUtterances).toHaveLength(1);
    expect(spokenUtterances[0].lang).toBe('en-IN');
    expect(spokenUtterances[0].rate).toBe(1.2);
    expect(spokenUtterances[0].voice?.name).toBe('Rishi');
    expect(synth.stop()).toBe(true);
    expect(synth.stop()).toBe(false);

    synth.configure({ locale: 'en-GB', rate: 0.85, voiceName: null });
    expect(synth.getLocale()).toBe('en-GB');
    expect(synth.getRate()).toBe(0.85);
  });

  it('configures recognizer locale, keyterms, and multi-alternative output', () => {
    const recognizer = new BrowserSpeechRecognizer({
      locale: 'en-IN',
      keyterms: ['INR', 'lakh', 'FastAPI'],
    });
    expect(createdRecognizer?.lang).toBe('en-IN');
    expect(createdRecognizer?.maxAlternatives).toBe(3);
    expect(recognizer.getKeyterms()).toEqual(['INR', 'lakh', 'FastAPI']);

    recognizer.setLocale('en-US');
    expect(createdRecognizer?.lang).toBe('en-US');
  });
});
