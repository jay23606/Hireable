import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AnalysisProgressPanel } from '@/components/profile/analysis-progress-panel';
import {
  createInitialPillarsState,
  isStreamRequested,
  parseNdjsonLines,
  type ProfileAnalysisStreamEvent,
} from '@/lib/profile-analysis-stream';
import { useProfileStore } from '@/stores/profile-store';

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: vi.fn(),
}));

vi.mock('@/lib/supabase-server', () => ({
  createAdminClient: vi.fn(),
}));

vi.mock('@/lib/backend-services', () => ({
  getAutomationBaseUrl: vi.fn(() => 'http://127.0.0.1:8001'),
  getProfileReviewBaseUrl: vi.fn(() => 'http://127.0.0.1:8000'),
  serviceRequest: vi.fn(),
}));

function encodeLine(obj: Record<string, unknown>): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(obj)}\n`);
}

function createControlledStream() {
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
    },
  });
  return {
    stream,
    enqueue: (obj: Record<string, unknown>) => {
      controllerRef?.enqueue(encodeLine(obj));
    },
    enqueueRaw: (text: string) => {
      controllerRef?.enqueue(new TextEncoder().encode(text));
    },
    close: () => {
      try {
        controllerRef?.close();
      } catch {
        // Stream may already be cancelled/closed by consumer.
      }
    },
  };
}

function createAdminMock(upserts: Array<{ table: string; payload: Record<string, unknown> }>) {
  return {
    from: vi.fn((table: string) => ({
      select: vi.fn(() => ({
        eq: vi.fn(() => ({
          single: vi.fn().mockResolvedValue({
            data: {
              id: 'student-1',
              email: 'student@example.com',
              display_name: 'Student One',
              role: 'student',
              github_username: 'octocat',
              leetcode_url: 'https://leetcode.com/u/octocat',
              resume_pdf_path: 'student-1/resume.pdf',
              onboarding_completed_at: '2026-10-01T00:00:00.000Z',
              created_at: '2026-10-01T00:00:00.000Z',
              projects: [],
            },
            error: null,
          }),
          maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
          eq: vi.fn(() => ({
            order: vi.fn(() => ({
              limit: vi.fn(() => ({
                maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
              })),
            })),
          })),
          order: vi.fn(() => ({
            limit: vi.fn().mockResolvedValue({ data: [], error: null }),
          })),
        })),
        or: vi.fn(() => ({
          eq: vi.fn(() => ({
            order: vi.fn(() => ({
              limit: vi.fn(() => ({
                maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
              })),
            })),
          })),
        })),
      })),
      update: vi.fn((payload: Record<string, unknown>) => ({
        eq: vi.fn().mockImplementation(async () => {
          upserts.push({ table, payload });
          return { error: null };
        }),
      })),
      upsert: vi.fn(async (payload: Record<string, unknown>) => {
        upserts.push({ table, payload });
        return { error: null };
      }),
    })),
    storage: {
      from: vi.fn(() => ({
        download: vi.fn().mockResolvedValue({
          data: new Blob(['%PDF-1.4 sample resume']),
          error: null,
        }),
      })),
    },
  };
}

describe('profile-analysis-stream helpers', () => {
  it('parses chunked NDJSON lines and reports malformed JSON or invalid schemas explicitly', () => {
    const partial = parseNdjsonLines('{"type":"stage","stage":"analyzing","message":"Running"}\n{"type":"can');
    expect(partial.errors).toEqual([]);
    expect(partial.events).toEqual([
      { type: 'stage', stage: 'analyzing', message: 'Running' },
    ]);
    expect(partial.rest).toBe('{"type":"can');

    const bad = parseNdjsonLines('{not-json}\n{"type":"unknown"}\n');
    expect(bad.events).toEqual([]);
    expect(bad.errors).toHaveLength(2);
    expect(bad.errors[0]).toContain('Malformed JSON');
    expect(bad.errors[1]).toContain('Invalid analysis stream event payload');
  });

  it('detects streaming opt-in via Accept header or body flag', () => {
    const ndjsonReq = new Request('http://localhost/api/profile-review/analyze', {
      headers: { Accept: 'application/x-ndjson' },
    });
    expect(isStreamRequested(ndjsonReq, null)).toBe(true);
    expect(isStreamRequested(new Request('http://localhost/api/profile-review/analyze'), { stream: true })).toBe(true);
    expect(isStreamRequested(new Request('http://localhost/api/profile-review/analyze'), {})).toBe(false);
  });
});

describe('POST /api/profile-review/analyze streaming mode', () => {
  const originalSecret = process.env.INTERNAL_SERVICE_SECRET;

  beforeEach(async () => {
    vi.clearAllMocks();
    process.env.INTERNAL_SERVICE_SECRET = 'test-internal-secret';
    const { createServerSessionClient } = await import('@/lib/supabase-session-server');
    vi.mocked(createServerSessionClient).mockReturnValue({
      auth: {
        getUser: vi.fn().mockResolvedValue({
          data: { user: { id: 'student-1', email: 'student@example.com' } },
          error: null,
        }),
      },
    } as unknown as ReturnType<typeof createServerSessionClient>);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env.INTERNAL_SERVICE_SECRET = originalSecret;
  });

  it('rejects unauthenticated streaming requests with 401 before opening stream', async () => {
    const { createServerSessionClient } = await import('@/lib/supabase-session-server');
    vi.mocked(createServerSessionClient).mockReturnValue({
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: null }),
      },
    } as unknown as ReturnType<typeof createServerSessionClient>);
    const { createAdminClient } = await import('@/lib/supabase-server');
    vi.mocked(createAdminClient).mockReturnValue(createAdminMock([]) as unknown as ReturnType<typeof createAdminClient>);

    const { POST } = await import('@/app/api/profile-review/analyze/route');
    const req = new Request('http://localhost:3000/api/profile-review/analyze', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/x-ndjson',
      },
      body: JSON.stringify({ userId: 'student-1', stream: true }),
    });

    const res = await POST(req);
    expect(res.status).toBe(401);
    expect(res.headers.get('content-type')).toContain('application/json');
  });

  it('streams resume result immediately while GitHub is still pending and avoids fake 70 fallback on failure', async () => {
    const upserts: Array<{ table: string; payload: Record<string, unknown> }> = [];
    const { createAdminClient } = await import('@/lib/supabase-server');
    vi.mocked(createAdminClient).mockReturnValue(createAdminMock(upserts) as unknown as ReturnType<typeof createAdminClient>);

    const upstream = createControlledStream();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(upstream.stream, {
      status: 200,
      headers: { 'Content-Type': 'application/x-ndjson' },
    })));

    const { POST } = await import('@/app/api/profile-review/analyze/route');
    const req = new Request('http://localhost:3000/api/profile-review/analyze', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/x-ndjson',
      },
      body: JSON.stringify({ userId: 'student-1', force_refresh: true, stream: true }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/x-ndjson');
    expect(res.body).not.toBeNull();

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const received: ProfileAnalysisStreamEvent[] = [];

    const readUntil = async (predicate: (events: ProfileAnalysisStreamEvent[]) => boolean) => {
      while (!predicate(received)) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parsed = parseNdjsonLines(buffer);
        expect(parsed.errors).toEqual([]);
        buffer = parsed.rest;
        received.push(...parsed.events);
      }
    };

    upstream.enqueue({
      type: 'started',
      pillars: { resume: 'running', github: 'running', leetcode: 'running', linkedin: 'skipped' },
    });
    upstream.enqueue({
      type: 'pillar',
      pillar: 'resume',
      status: 'completed',
      data: { score: 84 },
      error: null,
      duration_ms: 6,
    });

    await readUntil((evts) => evts.some((e) => e.type === 'pillar' && e.pillar === 'resume' && e.status === 'completed'));
    const resumeEvent = received.find((e) => e.type === 'pillar' && e.pillar === 'resume' && e.status === 'completed');
    expect(resumeEvent).toMatchObject({
      type: 'pillar',
      pillar: 'resume',
      status: 'completed',
      score: 84,
      durationMs: 6,
    });
    // Still no readiness or review DB commits yet while external pillars are running.
    expect(upserts.filter((u) => u.table === 'readiness_scores' || u.table === 'candidate_profile_reviews')).toEqual([]);

    upstream.enqueue({
      type: 'pillar',
      pillar: 'github',
      status: 'error',
      data: { score: 0 },
      error: 'Link invalid or service unreachable',
      duration_ms: 1400,
    });
    upstream.enqueue({
      type: 'pillar',
      pillar: 'leetcode',
      status: 'error',
      data: { score: 0 },
      error: 'Link invalid or service unreachable',
      duration_ms: 1800,
    });
    upstream.enqueue({
      type: 'complete',
      result: {
        resume_review: { score: 84 },
        github_review: { score: 0 },
        leetcode_review: { score: 0 },
        github_error: 'Link invalid or service unreachable',
        leetcode_error: 'Link invalid or service unreachable',
        extracted_projects: [],
      },
    });
    upstream.close();

    await readUntil((evts) => evts.some((e) => e.type === 'complete'));

    const ghEvents = received.filter(
      (e): e is Extract<ProfileAnalysisStreamEvent, { type: 'pillar' }> =>
        e.type === 'pillar' && e.pillar === 'github',
    );
    expect(ghEvents.some((e) => e.status === 'running')).toBe(true);
    expect(ghEvents[ghEvents.length - 1]).toMatchObject({
      status: 'error',
      score: null,
      error: 'Link invalid or service unreachable',
    });

    const completeEvent = received.find((e) => e.type === 'complete');
    expect(completeEvent?.type).toBe('complete');
    if (completeEvent?.type === 'complete') {
      const scores = completeEvent.payload.scores as Record<string, number>;
      expect(scores.resume).toBe(84);
      expect(scores.github).toBe(0);
      expect(scores.leetcode).toBe(0);
      const review = completeEvent.payload.review as Record<string, unknown>;
      expect(review.github_error).toBe('Link invalid or service unreachable');
    }
  });

  it('aborts upstream and skips DB commits when client cancels mid-stream', async () => {
    const upserts: Array<{ table: string; payload: Record<string, unknown> }> = [];
    const { createAdminClient } = await import('@/lib/supabase-server');
    vi.mocked(createAdminClient).mockReturnValue(createAdminMock(upserts) as unknown as ReturnType<typeof createAdminClient>);

    let upstreamSignalAborted = false;
    let markUpstreamStarted: (() => void) | null = null;
    const upstreamStarted = new Promise<void>((resolve) => {
      markUpstreamStarted = resolve;
    });
    const upstream = createControlledStream();
    vi.stubGlobal('fetch', vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        upstreamSignalAborted = true;
      });
      markUpstreamStarted?.();
      return new Response(upstream.stream, {
        status: 200,
        headers: { 'Content-Type': 'application/x-ndjson' },
      });
    }));

    const reqController = new AbortController();
    const { POST } = await import('@/app/api/profile-review/analyze/route');
    const req = new Request('http://localhost:3000/api/profile-review/analyze', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/x-ndjson',
      },
      body: JSON.stringify({ userId: 'student-1', stream: true }),
      signal: reqController.signal,
    });

    const res = await POST(req);
    const reader = res.body!.getReader();
    await upstreamStarted;

    reqController.abort();
    await reader.cancel();
    upstream.close();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(upstreamSignalAborted).toBe(true);
    expect(upserts.filter((u) => u.table === 'readiness_scores' || u.table === 'candidate_profile_reviews')).toEqual([]);
  });

  it('emits honest error and marks review failed when upstream stream ends without complete', async () => {
    const upserts: Array<{ table: string; payload: Record<string, unknown> }> = [];
    const { createAdminClient } = await import('@/lib/supabase-server');
    vi.mocked(createAdminClient).mockReturnValue(createAdminMock(upserts) as unknown as ReturnType<typeof createAdminClient>);

    const upstream = createControlledStream();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(upstream.stream, {
      status: 200,
      headers: { 'Content-Type': 'application/x-ndjson' },
    })));

    const { POST } = await import('@/app/api/profile-review/analyze/route');
    const req = new Request('http://localhost:3000/api/profile-review/analyze', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/x-ndjson',
      },
      body: JSON.stringify({ userId: 'student-1', stream: true }),
    });

    upstream.enqueue({
      type: 'pillar',
      pillar: 'resume',
      status: 'completed',
      data: { score: 80 },
      error: null,
      duration_ms: 5,
    });
    upstream.close();

    const res = await POST(req);
    const text = await res.text();
    const { events } = parseNdjsonLines(text);
    const errorEvent = events.find((e) => e.type === 'error');
    expect(errorEvent).toMatchObject({
      type: 'error',
      code: 'STREAM_INCOMPLETE',
    });
    const failedWrite = upserts.find((u) => u.table === 'candidate_profile_reviews');
    expect(failedWrite?.payload.status).toBe('failed');
  });

  it('falls back to /analyze-profile when /analyze-profile/stream returns 404', async () => {
    const upserts: Array<{ table: string; payload: Record<string, unknown> }> = [];
    const { createAdminClient } = await import('@/lib/supabase-server');
    vi.mocked(createAdminClient).mockReturnValue(createAdminMock(upserts) as unknown as ReturnType<typeof createAdminClient>);
    const { serviceRequest } = await import('@/lib/backend-services');
    vi.mocked(serviceRequest).mockResolvedValueOnce({
      resume_review: { score: 77 },
      github_review: { score: 66 },
      leetcode_review: null,
      extracted_projects: [],
    });

    vi.stubGlobal('fetch', vi.fn(async () => new Response('Not Found', { status: 404 })));

    const { POST } = await import('@/app/api/profile-review/analyze/route');
    const req = new Request('http://localhost:3000/api/profile-review/analyze', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/x-ndjson',
      },
      body: JSON.stringify({ userId: 'student-1', stream: true }),
    });

    const res = await POST(req);
    const { events, errors } = parseNdjsonLines(await res.text());
    expect(errors).toEqual([]);
    expect(events.some((e) => e.type === 'pillar' && e.pillar === 'resume' && e.score === 77)).toBe(true);
    expect(events.some((e) => e.type === 'complete')).toBe(true);
  });
});

describe('useProfileStore progressive streaming and cancel', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    useProfileStore.getState().reset();
  });

  it('surfaces resume score while GitHub is still running and supports cancellation without overwriting completed pillars', async () => {
    const hydrate = vi.fn(async () => {});
    useProfileStore.setState({ hydrate });

    const stream = createControlledStream();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream.stream, {
      status: 200,
      headers: { 'Content-Type': 'application/x-ndjson' },
    })));

    const promise = useProfileStore.getState().analyze('candidate-stream-1');
    const startedPillars = createInitialPillarsState();
    startedPillars.resume.status = 'running';
    startedPillars.github.status = 'running';

    stream.enqueue({
      type: 'started',
      stage: 'analyzing',
      message: 'Checking pillars…',
      pillars: startedPillars,
    });
    stream.enqueue({
      type: 'pillar',
      pillar: 'resume',
      status: 'completed',
      score: 88,
      error: null,
      durationMs: 7,
      message: null,
    });

    await vi.waitFor(() => {
      expect(useProfileStore.getState().analysisPillars.resume.status).toBe('completed');
    });

    expect(useProfileStore.getState().isAnalyzing).toBe(true);
    expect(useProfileStore.getState().analysisPillars.resume.score).toBe(88);
    expect(useProfileStore.getState().analysisPillars.github.status).toBe('running');

    useProfileStore.getState().cancelAnalysis();
    const ok = await promise;
    expect(ok).toBe(false);
    expect(useProfileStore.getState().isAnalyzing).toBe(false);
    expect(useProfileStore.getState().analysisStage).toBe('cancelled');
    expect(useProfileStore.getState().error).toBeNull();
    expect(useProfileStore.getState().analysisPillars.resume.score).toBe(88);
    expect(useProfileStore.getState().analysisPillars.github.status).toBe('cancelled');
    expect(hydrate).not.toHaveBeenCalled();
  });

  it('fails honestly when NDJSON stream ends without a complete event', async () => {
    const stream = createControlledStream();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream.stream, {
      status: 200,
      headers: { 'Content-Type': 'application/x-ndjson' },
    })));

    stream.enqueue({ type: 'stage', stage: 'analyzing', message: 'Analyzing…' });
    stream.close();

    const ok = await useProfileStore.getState().analyze('candidate-truncated');
    expect(ok).toBe(false);
    expect(useProfileStore.getState().analysisStage).toBe('error');
    expect(useProfileStore.getState().error).toBe('Analysis stream ended before completing.');
    expect(useProfileStore.getState().isAnalyzing).toBe(false);
  });

  it('completes streaming run and hydrates final state', async () => {
    const hydrate = vi.fn(async () => {});
    useProfileStore.setState({ hydrate });

    const stream = createControlledStream();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream.stream, {
      status: 200,
      headers: { 'Content-Type': 'application/x-ndjson' },
    })));

    stream.enqueue({
      type: 'pillar',
      pillar: 'resume',
      status: 'completed',
      score: 91,
      error: null,
      durationMs: 4,
      message: null,
    });
    stream.enqueue({
      type: 'complete',
      message: 'Analysis complete.',
      payload: {
        success: true,
        review: { scores: { resume: 91 } },
        readiness: {
          student_id: 'candidate-ok',
          total_score: 79,
          readiness_level: 'Placement ready',
          breakdown: {},
          top_actions: [],
          updated_at: '2026-12-29T02:00:00.000Z',
        },
      },
    });
    stream.close();

    const ok = await useProfileStore.getState().analyze('candidate-ok');
    expect(ok).toBe(true);
    expect(useProfileStore.getState().analysisStage).toBe('complete');
    expect(useProfileStore.getState().analysisPillars.resume.score).toBe(91);
    expect(useProfileStore.getState().readiness?.totalScore).toBe(79);
    expect(hydrate).toHaveBeenCalledWith('candidate-ok');
  });

  it('fails honestly when NDJSON stream contains malformed JSON', async () => {
    const stream = createControlledStream();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream.stream, {
      status: 200,
      headers: { 'Content-Type': 'application/x-ndjson' },
    })));

    stream.enqueueRaw('{bad-json}\n');
    stream.close();

    const ok = await useProfileStore.getState().analyze('candidate-bad-json');
    expect(ok).toBe(false);
    expect(useProfileStore.getState().analysisStage).toBe('error');
    expect(useProfileStore.getState().error).toContain('Malformed JSON');
    expect(useProfileStore.getState().isAnalyzing).toBe(false);
  });
});

describe('AnalysisProgressPanel', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders completed resume score alongside running, failed, and skipped pillars with cancel control', () => {
    const pillars = createInitialPillarsState();
    pillars.resume = { status: 'completed', score: 82, error: null, durationMs: 9, message: null };
    pillars.github = { status: 'running', score: null, error: null, durationMs: null, message: 'Checking…' };
    pillars.leetcode = { status: 'error', score: null, error: 'Profile not found', durationMs: 320, message: null };
    pillars.linkedin = { status: 'skipped', score: null, error: null, durationMs: null, message: 'No LinkedIn PDF uploaded' };
    const onCancel = vi.fn();

    render(
      React.createElement(AnalysisProgressPanel, {
        stage: 'analyzing',
        message: 'Evaluating resume and external profiles in parallel…',
        pillars,
        isAnalyzing: true,
        onCancel,
      }),
    );

    expect(screen.getByText('Checking pillars in parallel')).toBeInTheDocument();
    expect(screen.getByText('82/100')).toBeInTheDocument();
    expect(screen.getByText('9 ms')).toBeInTheDocument();
    expect(screen.getByText('Pending…')).toBeInTheDocument();
    expect(screen.getByText('Profile not found')).toBeInTheDocument();
    expect(screen.getByText('No LinkedIn PDF uploaded')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel profile analysis' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('hides cancel button once analysis finishes and surfaces error summary if any pillar failed', () => {
    const pillars = createInitialPillarsState();
    pillars.resume = { status: 'completed', score: 80, error: null, durationMs: 5, message: null };
    pillars.github = { status: 'error', score: null, error: 'Rate limit exceeded', durationMs: 410, message: null };

    render(
      React.createElement(AnalysisProgressPanel, {
        stage: 'complete',
        message: 'Done',
        pillars,
        isAnalyzing: false,
        onCancel: vi.fn(),
      }),
    );

    expect(screen.getByText('Analysis complete with issues')).toBeInTheDocument();
    expect(screen.getByText('Rate limit exceeded')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel profile analysis' })).not.toBeInTheDocument();
  });
});
