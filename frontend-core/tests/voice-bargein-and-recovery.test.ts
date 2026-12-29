import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import {
  BrowserSpeechRecognizer,
  detectAmbiguousNumberFacts,
  extractTranscriptAlternatives,
  isBargeInUtterance,
  isLikelyInterviewerEcho,
  type SpeechTranscriptMeta,
} from '@/lib/voice-speech-engine';
import { LIVEKIT_AUDIO_CAPTURE_DEFAULTS } from '@/hooks/use-livekit-interview';
import { useLiveKitInterviewStore } from '@/stores/livekit-interview-store';

const mockGetUser = vi.fn();
const mockMaybeSingle = vi.fn();
const mockAddGrant = vi.fn();
const mockToJwt = vi.fn();
const mockAccessTokenCtor = vi.fn();
const mockEnvBackup = { ...process.env };

vi.mock('livekit-server-sdk', () => ({
  AccessToken: class MockAccessToken {
    constructor(apiKey: string, apiSecret: string, opts: unknown) {
      mockAccessTokenCtor(apiKey, apiSecret, opts);
    }
    addGrant(grant: unknown) {
      mockAddGrant(grant);
    }
    toJwt() {
      return mockToJwt();
    }
  },
}));

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: {
      getUser: mockGetUser,
    },
  }),
}));

vi.mock('@/lib/supabase-service-server', () => ({
  createSupabaseServiceClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          or: () => ({
            maybeSingle: mockMaybeSingle,
          }),
        }),
      }),
    }),
  }),
}));

describe('STT alternatives and ambiguous number disambiguation (H-094 / #110)', () => {
  it('flags close numeric alternatives such as fifteen vs fifty and 15% vs 50%', () => {
    const alts = extractTranscriptAlternatives({
      length: 3,
      0: { transcript: 'We handled fifteen requests per second', confidence: 0.72 },
      1: { transcript: 'We handled fifty requests per second', confidence: 0.69 },
      2: { transcript: 'We handled fifteen requests per second', confidence: 0.5 },
    });
    expect(alts).toHaveLength(2);
    const facts = detectAmbiguousNumberFacts(alts);
    expect(facts).toHaveLength(1);
    expect(facts[0].kind).toBe('number');
    expect(facts[0].resolution).toBe('deferred');
    expect(facts[0].alternatives).toEqual([
      'We handled fifteen requests per second',
      'We handled fifty requests per second',
    ]);

    // Equivalent numeric notation should not produce false ambiguity
    const equivalent = detectAmbiguousNumberFacts([
      { text: 'Reduced latency by 15 percent', confidence: 0.9 },
      { text: 'Reduced latency by fifteen percent', confidence: 0.8 },
    ]);
    expect(equivalent).toEqual([]);

    // Non-numeric differences should not raise numeric disputes
    const nonNumeric = detectAmbiguousNumberFacts([
      { text: 'Used Redis caching', confidence: 0.8 },
      { text: 'Used Redis catching', confidence: 0.4 },
    ]);
    expect(nonNumeric).toEqual([]);
  });

  it('enforces maxAlternatives >= 2 and emits disputedFacts metadata in onresult', () => {
    const windowRecord = window as unknown as Record<string, unknown>;
    const originalRecognition = windowRecord.SpeechRecognition;
    interface MockRecShape {
      maxAlternatives: number;
      onresult: ((event: unknown) => void) | null;
    }
    let created: MockRecShape | undefined;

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
        created = this;
      }
    }
    windowRecord.SpeechRecognition = MockRecognition;

    try {
      const recognizer = new BrowserSpeechRecognizer({ maxAlternatives: 1 });
      if (!created) throw new Error('Expected MockRecognition to be constructed');
      expect(created.maxAlternatives).toBe(2);

      let receivedMeta: SpeechTranscriptMeta | undefined;
      recognizer.start((_text, _isFinal, meta) => {
        receivedMeta = meta;
      });
      created.onresult?.({
        resultIndex: 0,
        results: {
          length: 1,
          0: {
            isFinal: true,
            length: 2,
            0: { transcript: 'Saved 15 thousand rupees', confidence: 0.65 },
            1: { transcript: 'Saved 50 thousand rupees', confidence: 0.61 },
          },
        },
      });

      expect(receivedMeta?.alternatives).toHaveLength(2);
      expect(receivedMeta?.markingDeferred).toBe(true);
      expect(receivedMeta?.disputedFacts[0].kind).toBe('number');
    } finally {
      windowRecord.SpeechRecognition = originalRecognition;
    }
  });
});

describe('barge-in detection and LiveKit capture defaults (H-094 / #110)', () => {
  it('filters interviewer TTS echo while allowing genuine barge-in utterances', () => {
    const spoken = 'Question 1 of 5. Explain how database indexes work under the hood.';
    expect(isLikelyInterviewerEcho('database indexes work under the hood', spoken)).toBe(true);
    expect(isBargeInUtterance('database indexes work under the hood', spoken)).toBe(false);
    expect(isBargeInUtterance('wait', spoken)).toBe(true);
    expect(isBargeInUtterance('Actually I prefer discussing Redis caching', spoken)).toBe(true);
  });

  it('enables echo cancellation, noise suppression, and AGC explicitly', () => {
    expect(LIVEKIT_AUDIO_CAPTURE_DEFAULTS).toEqual({
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    });
  });
});

describe('LiveKit store reload preservation (H-094 / #110)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    useLiveKitInterviewStore.getState().reset();
  });

  it('preserves in-progress question, transcripts, and draftAnswer across reload without storing JWT', () => {
    const store = useLiveKitInterviewStore.getState();
    store.startInterview(
      'intv_123',
      'room_123',
      'Backend Engineer',
      'wss://livekit.example.com',
      'header.payload.signature',
      15,
      ['Redis']
    );
    store.updateCurrentQuestion({
      questionId: 'q2',
      text: 'Explain cache invalidation.',
      questionNumber: 2,
      totalQuestions: 5,
    });
    store.addTranscript({
      id: 't1',
      speaker: 'student',
      text: 'I used write-through caching',
      final: true,
      timestamp: 1000,
    });
    store.updateDraftAnswer('We also added jittered TTL to');

    // Simulate full page reload by clearing memory state and re-hydrating from storage
    useLiveKitInterviewStore.setState({ currentInterview: null, isHydrated: false });
    useLiveKitInterviewStore.getState().hydrate();

    const restored = useLiveKitInterviewStore.getState().currentInterview;
    expect(restored).not.toBeNull();
    expect(restored?.status).toBe('paused');
    expect(restored?.token).toBe('');
    expect(restored?.currentQuestion?.questionNumber).toBe(2);
    expect(restored?.transcripts).toHaveLength(1);
    expect(restored?.draftAnswer).toBe('We also added jittered TTL to');
  });
});

describe('POST /api/interview/resume (H-094 / #110)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.LIVEKIT_API_KEY = 'devkey';
    process.env.LIVEKIT_API_SECRET = 'devsecret_long_enough_for_hs256_signing_key';
    process.env.NEXT_PUBLIC_LIVEKIT_URL = 'wss://hireable.livekit.cloud';
  });

  afterEach(() => {
    process.env = { ...mockEnvBackup };
  });

  it('rejects unauthenticated, missing, completed, and unconfigured resume requests honestly', async () => {
    const { POST } = await import('@/app/api/interview/resume/route');

    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    const unauth = await POST(
      new NextRequest('http://localhost/api/interview/resume', {
        method: 'POST',
        body: JSON.stringify({ interviewId: 'intv_1' }),
      })
    );
    expect(unauth.status).toBe(401);

    mockGetUser.mockResolvedValue({ data: { user: { id: 'u1', email: 'a@b.com' } }, error: null });
    const badReq = await POST(
      new NextRequest('http://localhost/api/interview/resume', {
        method: 'POST',
        body: JSON.stringify({}),
      })
    );
    expect(badReq.status).toBe(400);

    mockMaybeSingle.mockResolvedValueOnce({ data: null, error: null });
    const notFound = await POST(
      new NextRequest('http://localhost/api/interview/resume', {
        method: 'POST',
        body: JSON.stringify({ interviewId: 'intv_missing' }),
      })
    );
    expect(notFound.status).toBe(404);

    mockMaybeSingle.mockResolvedValueOnce({
      data: {
        id: 'intv_done',
        livekit_room_name: 'room_1',
        status: 'completed',
      },
      error: null,
    });
    const completed = await POST(
      new NextRequest('http://localhost/api/interview/resume', {
        method: 'POST',
        body: JSON.stringify({ interviewId: 'intv_done' }),
      })
    );
    expect(completed.status).toBe(409);

    delete process.env.LIVEKIT_API_KEY;
    mockMaybeSingle.mockResolvedValueOnce({
      data: {
        id: 'intv_live',
        livekit_room_name: 'room_1',
        status: 'in_progress',
        config: { durationMinutes: 15 },
      },
      error: null,
    });
    const misconfigured = await POST(
      new NextRequest('http://localhost/api/interview/resume', {
        method: 'POST',
        body: JSON.stringify({ interviewId: 'intv_live' }),
      })
    );
    expect(misconfigured.status).toBe(503);
  });

  it('mints a fresh LiveKit token for an owned in-progress interview session', async () => {
    const { POST } = await import('@/app/api/interview/resume/route');
    mockToJwt.mockResolvedValueOnce('header.payload.signature');
    mockGetUser.mockResolvedValueOnce({
      data: { user: { id: 'student-1', email: 'asha@example.com' } },
      error: null,
    });
    mockMaybeSingle.mockResolvedValueOnce({
      data: {
        id: 'intv_live',
        livekit_room_name: 'interview_student-1_abc',
        target_role: 'Backend Engineer',
        status: 'in_progress',
        config: { durationMinutes: 20, topics: ['Redis'] },
        transcript: [{ speaker: 'ai', text: 'Question 1', turn_id: 1 }],
        started_at: '2026-12-29T10:00:00.000Z',
      },
      error: null,
    });

    const resp = await POST(
      new NextRequest('http://localhost/api/interview/resume', {
        method: 'POST',
        body: JSON.stringify({ interviewId: 'intv_live' }),
      })
    );
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as {
      interviewId: string;
      roomName: string;
      token: string;
      serverUrl: string;
      durationMinutes: number;
      transcript: unknown[];
    };
    expect(body.interviewId).toBe('intv_live');
    expect(body.roomName).toBe('interview_student-1_abc');
    expect(body.serverUrl).toBe('wss://hireable.livekit.cloud');
    expect(body.token.split('.')).toHaveLength(3);
    expect(body.durationMinutes).toBe(20);
    expect(body.transcript).toHaveLength(1);
    expect(mockAccessTokenCtor).toHaveBeenCalledWith(
      'devkey',
      'devsecret_long_enough_for_hs256_signing_key',
      expect.objectContaining({ identity: 'student_student-1', ttl: 35 * 60 })
    );
    expect(mockAddGrant).toHaveBeenCalledWith(
      expect.objectContaining({
        roomJoin: true,
        room: 'interview_student-1_abc',
        canPublish: true,
        canSubscribe: true,
        canPublishData: true,
      })
    );
  });
});
