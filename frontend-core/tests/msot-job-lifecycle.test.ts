import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextRequest } from 'next/server';
import { summarizeMsotJobs } from '@/lib/admin-dashboard';
import { normalizeDiscoveredJobs as normalizeJobPostings } from '@/lib/data-adapters';
import { normalizeDiscoveredJob } from '@/lib/discovered-jobs';
import {
  buildMsotJobApplicantView,
  collectApplicationStudentIds,
  normalizeMsotJobAuditLogs,
} from '@/lib/msot-jobs';
import { buildNotificationFeed } from '@/lib/notifications';

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  serviceFrom: vi.fn(),
  clientFrom: vi.fn(),
  refresh: vi.fn(),
  revalidateJobsCache: vi.fn(async () => ({ success: true })),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: hoisted.refresh,
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));

vi.mock('sonner', () => ({
  toast: {
    success: hoisted.toastSuccess,
    error: hoisted.toastError,
    warning: hoisted.toastWarning,
  },
}));

vi.mock('@/app/actions/revalidate-jobs', () => ({
  revalidateJobsCache: hoisted.revalidateJobsCache,
}));

vi.mock('@/lib/supabase-client', () => ({
  isSupabaseConfigured: true,
  supabase: {
    from: hoisted.clientFrom,
  },
}));

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: { getUser: hoisted.getUser },
  }),
}));

vi.mock('@/lib/supabase-service-server', () => ({
  createSupabaseServiceClient: () => ({
    from: hoisted.serviceFrom,
  }),
}));

import { POST as auditPost } from '@/app/api/admin/jobs/audit/route';
import { AdminJobsWorkspace } from '@/components/admin/AdminJobsWorkspace';

import type { DiscoveredJob } from '@/types';

const baseJob: DiscoveredJob = {
  id: 'msot-1',
  title: 'Backend Engineer',
  company: 'MSOT Partner',
  location: 'Remote',
  url: 'https://partner.example/jobs/1',
  source: 'msot',
  description: 'Role description',
  required_skills: ['TypeScript'],
  matched_skills: [],
  relevance_score: 0,
  match_reason: 'Official MSOT role',
  is_remote: true,
  job_type: 'full_time',
  employment_type: 'full_time',
  publication_status: 'published',
  is_msot_post: true,
  posted_at: '2026-10-20T08:00:00.000Z',
};

describe('Issue #69: MSOT RLS migration contract', () => {
  const migrationSql = readFileSync(
    join(process.cwd(), 'supabase/migrations/20261229000000_msot_job_lifecycle_rls_audit.sql'),
    'utf8',
  );

  it('restores publication_status=published and is_msot_admin() on discovered_jobs SELECT policy', () => {
    expect(migrationSql).toContain("CHECK (publication_status IN ('published', 'unpublished', 'retired'))");
    expect(migrationSql).toContain('DROP POLICY IF EXISTS "Students view personal matches and MSOT posts"');
    expect(migrationSql).toMatch(/publication_status\s*=\s*'published'[\s\S]*is_msot_post\s*=\s*true[\s\S]*OR\s+public\.is_msot_admin\(\)/);
    expect(migrationSql).toContain('CREATE TABLE IF NOT EXISTS public.msot_job_audit_logs');
    expect(migrationSql).toContain('CREATE TABLE IF NOT EXISTS public.student_notifications');
    expect(migrationSql).toContain('enforce_student_notification_update');
  });
});

describe('Issue #69: distinct confirmed applicant counts and retired status', () => {
  it('excludes saved/empty/unknown statuses and deduplicates repeated rows per student and job', () => {
    const applications = [
      {
        student_id: 'student-1',
        job_id: 'msot-1',
        status: 'saved',
        applied_at: '2026-10-20T10:00:00.000Z',
      },
      {
        student_id: 'student-1',
        job_id: 'msot-1',
        status: 'applied',
        applied_at: '2026-10-20T11:00:00.000Z',
      },
      {
        student_id: 'student-1',
        job_id: 'msot-1',
        status: 'Shortlisted',
        applied_at: '2026-10-20T12:00:00.000Z',
      },
      {
        student_id: 'student-2',
        job_id: 'msot-1',
        status: 'Saved',
        applied_at: '2026-10-20T12:00:00.000Z',
      },
      {
        student_id: 'student-3',
        job_id: 'msot-1',
        status: '',
        applied_at: '2026-10-20T12:00:00.000Z',
      },
      {
        student_id: 'student-1',
        job_id: 'msot-2',
        status: 'interviewing',
        applied_at: '2026-10-20T13:00:00.000Z',
      },
    ];
    const profiles = [
      { id: 'student-1', display_name: 'Aarav', email: 'aarav@example.com' },
      { id: 'student-2', display_name: 'Saved Only', email: 'saved@example.com' },
    ];

    expect(collectApplicationStudentIds(applications)).toEqual(['student-1']);

    const jobs = [baseJob, { ...baseJob, id: 'msot-2', publication_status: 'retired' }];
    const result = buildMsotJobApplicantView(jobs, applications, profiles);
    expect(result[0].applicants).toHaveLength(1);
    expect(result[0].applicants[0]).toMatchObject({
      userId: 'student-1',
      status: 'shortlisted',
    });
    expect(result[1].publication_status).toBe('retired');
    expect(result[1].applicants).toHaveLength(1);
    expect(result[1].applicants[0].status).toBe('interview');
  });

  it('preserves retired status across normalizers and dashboard summaries', () => {
    expect(normalizeDiscoveredJob({ ...baseJob, publication_status: 'retired' })?.publication_status).toBe('retired');
    expect(normalizeJobPostings([{ ...baseJob, publication_status: 'retired' }])[0].status).toBe('retired');

    const summary = summarizeMsotJobs([
      { ...baseJob, applicants: [] },
      { ...baseJob, id: 'msot-2', publication_status: 'unpublished', applicants: [] },
      { ...baseJob, id: 'msot-3', publication_status: 'retired', applicants: [] },
    ]);
    expect(summary.published).toBe(1);
    expect(summary.unpublished).toBe(1);
    expect(summary.retired).toBe(1);
  });

  it('normalizes audit logs newest-first and integrates persisted student notifications', () => {
    const logs = normalizeMsotJobAuditLogs([
      {
        id: 'log-1',
        job_id: 'msot-1',
        action: 'created',
        summary: 'Created draft',
        actor_name: 'Prof A',
        created_at: '2026-10-20T09:00:00.000Z',
      },
      {
        id: 'log-2',
        job_id: 'msot-1',
        action: 'retired',
        summary: 'Retired role',
        actor_name: 'Prof B',
        created_at: '2026-10-21T09:00:00.000Z',
      },
    ]);
    expect(logs.map((item) => item.id)).toEqual(['log-2', 'log-1']);

    const feed = buildNotificationFeed(
      {
        userId: 'student-1',
        remainingInterviews: 2,
        matchedJobCount: 0,
        jobsHydrated: true,
        studentNotifications: [
          {
            id: 'n1',
            title: 'MSOT role retired',
            message: 'Backend Engineer is closed.',
            kind: 'msot_job_retired',
            readAt: null,
            createdAt: '2026-10-21T09:00:00.000Z',
          },
        ],
      },
      [],
    );
    expect(feed[0]).toMatchObject({
      id: 'msot-n1',
      title: 'MSOT role retired',
      type: 'warning',
      read: false,
    });
  });
});

describe('Issue #69: POST /api/admin/jobs/audit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects unauthenticated (401) and non-admin (403) callers', async () => {
    hoisted.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    const unauthRes = await auditPost(
      new NextRequest('http://localhost:3000/api/admin/jobs/audit', {
        method: 'POST',
        body: JSON.stringify({ jobId: 'msot-1', action: 'retired', summary: 'Retired' }),
      }),
    );
    expect(unauthRes.status).toBe(401);

    hoisted.getUser.mockResolvedValueOnce({ data: { user: { id: 'student-1' } }, error: null });
    hoisted.serviceFrom.mockReturnValueOnce({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: { id: 'student-1', role: 'student' }, error: null }),
        }),
      }),
    });
    const forbiddenRes = await auditPost(
      new NextRequest('http://localhost:3000/api/admin/jobs/audit', {
        method: 'POST',
        body: JSON.stringify({ jobId: 'msot-1', action: 'retired', summary: 'Retired' }),
      }),
    );
    expect(forbiddenRes.status).toBe(403);
  });

  it('records audit log and notifies only distinct confirmed applicants on retire', async () => {
    const auditInsert = vi.fn(() => ({
      select: () => ({
        maybeSingle: async () => ({
          data: {
            id: 'audit-1',
            job_id: 'msot-1',
            action: 'retired',
            previous_status: 'published',
            next_status: 'retired',
            actor_id: 'admin-1',
            actor_name: 'Prof Rao',
            summary: 'Retired role',
            created_at: '2026-10-21T10:00:00.000Z',
          },
          error: null,
        }),
      }),
    }));
    const notifyInsert = vi.fn(async () => ({ error: null }));

    hoisted.getUser.mockResolvedValueOnce({ data: { user: { id: 'admin-1' } }, error: null });
    hoisted.serviceFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { id: 'admin-1', role: 'admin', display_name: 'Prof Rao', email: 'rao@example.com' },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'msot_job_audit_logs') {
        return { insert: auditInsert };
      }
      if (table === 'application_tracker') {
        return {
          select: () => ({
            eq: () => ({
              in: async () => ({
                data: [
                  { student_id: 's1', job_id: 'msot-1', status: 'saved', applied_at: '2026-10-20T08:00:00.000Z' },
                  { student_id: 's2', job_id: 'msot-1', status: 'applied', applied_at: '2026-10-20T09:00:00.000Z' },
                  { student_id: 's2', job_id: 'msot-1', status: 'shortlisted', applied_at: '2026-10-20T10:00:00.000Z' },
                ],
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'student_notifications') {
        return { insert: notifyInsert };
      }
      throw new Error(`Unexpected table ${table}`);
    });

    const res = await auditPost(
      new NextRequest('http://localhost:3000/api/admin/jobs/audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jobId: 'msot-1',
          action: 'retired',
          previousStatus: 'published',
          nextStatus: 'retired',
          title: 'Backend Engineer',
          company: 'MSOT Partner',
          summary: 'Retired role',
        }),
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { notifiedCount: number; auditLog: { id: string } };
    expect(body.auditLog.id).toBe('audit-1');
    expect(body.notifiedCount).toBe(1);
    expect(notifyInsert).toHaveBeenCalledWith([
      expect.objectContaining({
        student_id: 's2',
        job_id: 'msot-1',
        kind: 'msot_job_retired',
      }),
    ]);
  });

  it('notifies all students on publish and returns explicit warning if notification insert fails', async () => {
    hoisted.getUser.mockResolvedValueOnce({ data: { user: { id: 'admin-1' } }, error: null });
    hoisted.serviceFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: (_col: string, val: string) => {
              if (val === 'student') {
                return Promise.resolve({ data: [{ id: 's1' }, { id: 's2' }], error: null });
              }
              return {
                maybeSingle: async () => ({
                  data: { id: 'admin-1', role: 'admin', display_name: 'Prof Rao', email: 'rao@example.com' },
                  error: null,
                }),
              };
            },
          }),
        };
      }
      if (table === 'msot_job_audit_logs') {
        return {
          insert: () => ({
            select: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'audit-2',
                  job_id: 'msot-1',
                  action: 'published',
                  actor_id: 'admin-1',
                  actor_name: 'Prof Rao',
                  summary: 'Published role',
                  created_at: '2026-10-21T10:00:00.000Z',
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'student_notifications') {
        return {
          insert: async () => ({ error: new Error('notification table offline') }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    });

    const res = await auditPost(
      new NextRequest('http://localhost:3000/api/admin/jobs/audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jobId: 'msot-1',
          action: 'published',
          nextStatus: 'published',
          title: 'Backend Engineer',
          company: 'MSOT Partner',
          summary: 'Published role',
        }),
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { warning: string | null; notifiedCount: number };
    expect(body.notifiedCount).toBe(0);
    expect(body.warning).toContain('notification table offline');
  });
});

describe('Issue #69: AdminJobsWorkspace retire/restore & audit trail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.revalidateJobsCache.mockResolvedValue({ success: true });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('retires a published role, restores it to draft, and renders returned audit entries', async () => {
    const updateCalls: Array<Record<string, unknown>> = [];
    hoisted.clientFrom.mockImplementation(() => ({
      update: (payload: Record<string, unknown>) => {
        updateCalls.push(payload);
        return {
          eq: () => ({
            eq: () => ({
              select: async () => ({ data: [{ id: 'msot-1' }], error: null }),
            }),
          }),
        };
      },
    }));

    let eventCounter = 0;
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      eventCounter += 1;
      const body = JSON.parse(String(init?.body)) as { action: string; summary: string };
      return new Response(
        JSON.stringify({
          success: true,
          notifiedCount: 1,
          auditLog: {
            id: `audit-${eventCounter}`,
            jobId: 'msot-1',
            action: body.action,
            previousStatus: null,
            nextStatus: null,
            actorId: 'admin-1',
            actorName: 'Prof Rao',
            summary: body.summary,
            createdAt: '2026-10-21T10:00:00.000Z',
          },
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      React.createElement(AdminJobsWorkspace, {
        jobs: [{ ...baseJob, applicants: [] }],
        loadError: null,
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Retire Backend Engineer' }));
    await waitFor(() => {
      expect(updateCalls[0].publication_status).toBe('retired');
      expect(screen.getByRole('button', { name: 'Restore Backend Engineer' })).toBeInTheDocument();
      expect(screen.getByText(/Retired "Backend Engineer"/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Restore Backend Engineer' }));
    await waitFor(() => {
      expect(updateCalls[1].publication_status).toBe('unpublished');
      expect(screen.getByRole('button', { name: 'Publish Backend Engineer' })).toBeInTheDocument();
      expect(screen.getByText(/Restored "Backend Engineer"/i)).toBeInTheDocument();
    });
  });

  it('surfaces audit load error honestly without hiding it', () => {
    render(
      React.createElement(AdminJobsWorkspace, {
        jobs: [],
        loadError: null,
        auditError: 'Audit history could not be loaded.',
      }),
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Audit history could not be loaded.');
  });
});
