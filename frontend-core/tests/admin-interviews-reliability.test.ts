import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  ADMIN_AUDIO_SIGNED_URL_TTL_SECONDS,
  ADMIN_INTERVIEW_COLUMNS,
  extractInterviewRecordingPath,
  isSignedUrlExpired,
  normalizeFacultyVivas,
  parseAdminInterviewPage,
  resolveInterviewAudioUrls,
} from '@/lib/admin-interviews';

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  sessionFrom: vi.fn(),
  serviceFrom: vi.fn(),
  createSignedUrl: vi.fn(),
  redirect: vi.fn((path: string) => {
    throw new Error(`NEXT_REDIRECT:${path}`);
  }),
  refresh: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  redirect: hoisted.redirect,
  useRouter: () => ({ refresh: hoisted.refresh, push: vi.fn(), replace: vi.fn() }),
}));

vi.mock('@/lib/supabase-client', () => ({
  isSupabaseConfigured: true,
  supabase: { rpc: vi.fn() },
}));

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: { getUser: hoisted.getUser },
    from: hoisted.sessionFrom,
  }),
}));

vi.mock('@/lib/supabase-service-server', () => ({
  createSupabaseServiceClient: () => ({
    from: hoisted.serviceFrom,
    storage: {
      from: () => ({
        createSignedUrl: hoisted.createSignedUrl,
      }),
    },
  }),
}));

import AdminInterviewsPage from '@/app/(admin)/admin-interviews/page';
import { AdminInterviewsWorkspace } from '@/components/admin/AdminInterviewsWorkspace';

function makeJwtWithExp(expSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ exp: expSeconds })).toString('base64url');
  return `${header}.${payload}.sig`;
}

const baseSession = {
  id: 'intv-1',
  student_id: 'student-1',
  user_id: 'student-1',
  target_role: 'Backend Engineer',
  status: 'completed',
  interview_score: 80,
  completed_at: '2026-10-20T10:00:00.000Z',
  created_at: '2026-10-20T09:30:00.000Z',
  transcript: [{ speaker: 'student', timestamp_sec: 0, text: 'Hello' }],
};

describe('Issue #68: pagination and audio URL helpers', () => {
  it('parses admin interview page query safely', () => {
    expect(parseAdminInterviewPage(undefined)).toBe(1);
    expect(parseAdminInterviewPage('0')).toBe(1);
    expect(parseAdminInterviewPage('-3')).toBe(1);
    expect(parseAdminInterviewPage('abc')).toBe(1);
    expect(parseAdminInterviewPage('3')).toBe(3);
    expect(parseAdminInterviewPage(['2', '9'])).toBe(2);
  });

  it('extracts safe interview recording paths and rejects unsafe schemes or traversal', () => {
    expect(extractInterviewRecordingPath('student-1/intv-1/recording.webm')).toBe('student-1/intv-1/recording.webm');
    expect(extractInterviewRecordingPath('interview_recordings/student-1/intv-1.webm')).toBe('student-1/intv-1.webm');
    expect(
      extractInterviewRecordingPath(
        'https://proj.supabase.co/storage/v1/object/sign/interview_recordings/student-1/intv-1.webm?token=abc',
      ),
    ).toBe('student-1/intv-1.webm');
    expect(extractInterviewRecordingPath('javascript:alert(1)')).toBeNull();
    expect(extractInterviewRecordingPath('student-1/../secret.webm')).toBeNull();
    expect(extractInterviewRecordingPath('https://media.example/interviews/intv-1.mp3')).toBeNull();
  });

  it('detects expired vs valid signed JWT URLs and handles re-signing', async () => {
    const nowMs = Date.UTC(2026, 11, 29, 6, 0, 0);
    const expiredUrl = `https://proj.supabase.co/storage/v1/object/sign/interview_recordings/student-1/a.webm?token=${makeJwtWithExp(Math.floor(nowMs / 1000) - 60)}`;
    const validUrl = `https://proj.supabase.co/storage/v1/object/sign/interview_recordings/student-1/b.webm?token=${makeJwtWithExp(Math.floor(nowMs / 1000) + 3600)}`;

    expect(isSignedUrlExpired(expiredUrl, nowMs)).toBe(true);
    expect(isSignedUrlExpired(validUrl, nowMs)).toBe(false);
    expect(isSignedUrlExpired('https://media.example/a.mp3', nowMs)).toBe(false);

    const normalized = normalizeFacultyVivas(
      [
        { ...baseSession, id: 's-expired', audio_url: expiredUrl },
        { ...baseSession, id: 's-relative', audio_url: 'student-1/rel.webm' },
        { ...baseSession, id: 's-external', audio_url: 'https://media.example/ext.mp3' },
        { ...baseSession, id: 's-missing', audio_url: null },
      ],
      [],
      [],
      nowMs,
    );

    expect(normalized[0]).toMatchObject({ audioUrl: null, audioPath: 'student-1/a.webm', audioStatus: 'expired' });
    expect(normalized[1]).toMatchObject({ audioUrl: null, audioPath: 'student-1/rel.webm', audioStatus: 'expired' });
    expect(normalized[2]).toMatchObject({ audioUrl: 'https://media.example/ext.mp3', audioPath: null, audioStatus: 'available' });
    expect(normalized[3]).toMatchObject({ audioUrl: null, audioPath: null, audioStatus: 'missing' });

    const createSignedUrl = vi.fn(async (path: string) => {
      if (path === 'student-1/rel.webm') {
        return { data: null, error: { message: 'Object not found' } };
      }
      return { data: { signedUrl: validUrl }, error: null };
    });

    const resolved = await resolveInterviewAudioUrls(normalized, { createSignedUrl });
    expect(createSignedUrl).toHaveBeenCalledWith('student-1/a.webm', ADMIN_AUDIO_SIGNED_URL_TTL_SECONDS);
    expect(createSignedUrl).toHaveBeenCalledWith('student-1/rel.webm', ADMIN_AUDIO_SIGNED_URL_TTL_SECONDS);
    expect(resolved[0]).toMatchObject({ audioUrl: validUrl, audioStatus: 'available' });
    expect(resolved[1]).toMatchObject({ audioUrl: null, audioStatus: 'expired' });
    expect(resolved[2]).toMatchObject({ audioUrl: 'https://media.example/ext.mp3', audioStatus: 'available' });
  });
});

describe('Issue #68: AdminInterviewsPage bounded query and error alerts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.getUser.mockResolvedValue({ data: { user: { id: 'admin-1' } }, error: null });
    hoisted.sessionFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: { role: 'admin' }, error: null }),
        }),
      }),
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('uses explicit columns, completed status filter, bounded range, and surfaces load errors', async () => {
    const selectSpy = vi.fn();
    const eqSpy = vi.fn();
    const rangeSpy = vi.fn();

    hoisted.serviceFrom.mockImplementation((table: string) => {
      if (table === 'interview_sessions') {
        return {
          select: (...args: unknown[]) => {
            selectSpy(...args);
            return {
              eq: (...eqArgs: unknown[]) => {
                eqSpy(...eqArgs);
                return {
                  order: () => ({
                    order: () => ({
                      range: (...rangeArgs: unknown[]) => {
                        rangeSpy(...rangeArgs);
                        return Promise.resolve({
                          data: null,
                          count: null,
                          error: { message: 'connection refused' },
                        });
                      },
                    }),
                  }),
                };
              },
            };
          },
        };
      }
      throw new Error(`Unexpected table ${table}`);
    });

    const element = await AdminInterviewsPage({ searchParams: { page: '2' } });
    expect(selectSpy).toHaveBeenCalledWith(ADMIN_INTERVIEW_COLUMNS, { count: 'exact' });
    expect(eqSpy).toHaveBeenCalledWith('status', 'completed');
    expect(rangeSpy).toHaveBeenCalledWith(25, 49);

    render(element);
    expect(screen.getByRole('alert')).toHaveTextContent('Completed viva sessions could not be loaded.');
    expect(screen.queryByText('0 Completed Interviews')).not.toBeInTheDocument();
    expect(screen.getAllByText('—')).toHaveLength(2);
  });

  it('shows expired state for failed/expired recordings and renders pagination links', () => {
    const [expiredRecord] = normalizeFacultyVivas(
      [{ ...baseSession, audio_url: 'student-1/missing.webm' }],
      [{ id: 'student-1', display_name: 'Asha Rao', email: 'asha@example.com' }],
    );

    render(
      React.createElement(AdminInterviewsWorkspace, {
        interviews: [expiredRecord],
        loadError: null,
        profilesError: 'Candidate profile details could not be loaded.',
        page: 1,
        pageSize: 25,
        totalCount: 60,
      }),
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Candidate profile details could not be loaded.');
    expect(screen.getByRole('link', { name: 'Next' })).toHaveAttribute('href', '/admin-interviews?page=2');

    fireEvent.click(screen.getByRole('button', { name: "Review Asha Rao's interview for Backend Engineer" }));
    expect(screen.getByText(/Audio recording expired or could not be loaded/i)).toBeInTheDocument();
  });

  it('switches to expired notice if playable audio fails at runtime', () => {
    const [playableRecord] = normalizeFacultyVivas(
      [{ ...baseSession, audio_url: 'https://media.example/ext.mp3' }],
      [{ id: 'student-1', display_name: 'Asha Rao', email: 'asha@example.com' }],
    );

    render(
      React.createElement(AdminInterviewsWorkspace, {
        interviews: [playableRecord],
        loadError: null,
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: "Review Asha Rao's interview for Backend Engineer" }));
    const audioEl = screen.getByLabelText('Interview audio recording');
    fireEvent.error(audioEl);
    expect(screen.getByText(/Audio recording expired or could not be loaded/i)).toBeInTheDocument();
  });
});
