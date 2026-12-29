import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { extractLeetCodeHandle, normalizeCodingProfileUrl } from '@/lib/onboarding';
import { PdfDropzone } from '@/components/onboarding/pdf-dropzone';

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  getSession: vi.fn(),
  serviceRequest: vi.fn(),
  storageUpload: vi.fn(),
  storageRemove: vi.fn(),
  storageDownload: vi.fn(),
  profileUpdate: vi.fn(),
  profileUpsert: vi.fn(),
  profileSingle: vi.fn(),
  analyzeMock: vi.fn(),
  hydrateMock: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  toastLoading: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  state: {
    user: null as { id: string; email: string; displayName: string; role: 'student' } | null,
    profile: null as Record<string, unknown> | null,
    analysisStage: null as string | null,
  },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: hoisted.push,
    replace: hoisted.replace,
  }),
}));

vi.mock('@/lib/toast', () => ({
  toast: {
    success: hoisted.toastSuccess,
    warning: hoisted.toastWarning,
    error: hoisted.toastError,
    info: hoisted.toastInfo,
    loading: hoisted.toastLoading,
  },
}));

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: {
      getUser: hoisted.getUser,
    },
  }),
}));

vi.mock('@/lib/backend-services', () => ({
  getAutomationBaseUrl: () => 'http://127.0.0.1:8001',
  getProfileReviewBaseUrl: () => 'http://127.0.0.1:8000',
  serviceRequest: hoisted.serviceRequest,
}));

vi.mock('@/lib/supabase-server', () => ({
  createAdminClient: () => ({
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          single: () => hoisted.profileSingle(),
          maybeSingle: async () => ({ data: null, error: null }),
          eq: () => ({
            order: () => ({
              limit: () => ({
                maybeSingle: async () => ({ data: null, error: null }),
              }),
            }),
          }),
          order: () => ({
            limit: async () => ({ data: [], error: null }),
          }),
        }),
        or: () => ({
          eq: () => ({
            order: () => ({
              limit: () => ({
                maybeSingle: async () => ({ data: null, error: null }),
              }),
            }),
          }),
        }),
      }),
      update: (payload: Record<string, unknown>) => ({
        eq: () => hoisted.profileUpdate(table, payload),
      }),
      upsert: (payload: Record<string, unknown>) => hoisted.profileUpsert(table, payload),
    }),
    storage: {
      from: () => ({
        download: hoisted.storageDownload,
      }),
    },
  }),
}));

vi.mock('@/lib/supabase-client', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      getSession: hoisted.getSession,
    },
    storage: {
      from: () => ({
        upload: hoisted.storageUpload,
        remove: hoisted.storageRemove,
      }),
    },
    from: (table: string) => ({
      update: (payload: Record<string, unknown>) => ({
        eq: () => hoisted.profileUpdate(table, payload),
      }),
      upsert: (payload: Record<string, unknown>) => hoisted.profileUpsert(table, payload),
    }),
  },
}));

vi.mock('@/stores/auth-store', () => {
  const useAuthStore = Object.assign(
    <T,>(selector: (state: { user: typeof hoisted.state.user; hydrate: () => void; signOut: () => Promise<void> }) => T): T =>
      selector({ user: hoisted.state.user, hydrate: vi.fn(), signOut: async () => {} }),
    {
      getState: () => ({ user: hoisted.state.user, hydrate: vi.fn(), signOut: async () => {} }),
    },
  );
  return { useAuthStore };
});

vi.mock('@/stores/profile-store', () => {
  const makeState = () => ({
    profile: hoisted.state.profile,
    readiness: null,
    review: null,
    isAnalyzing: false,
    analysisStage: hoisted.state.analysisStage,
    analysisMessage: null,
    analysisPillars: null,
    hydrate: hoisted.hydrateMock,
    analyze: hoisted.analyzeMock,
    cancelAnalysis: vi.fn(),
  });
  const useProfileStore = Object.assign(
    <T,>(selector: (state: ReturnType<typeof makeState>) => T): T => selector(makeState()),
    { getState: makeState },
  );
  return { useProfileStore };
});

import { POST as analyzePost } from '@/app/api/profile-review/analyze/route';
import ResourcesPage from '@/app/(student)/resources/page';
import ProfilePage from '@/app/(dashboard)/profile/page';

describe('Issue #87: coding profile URL preservation helpers', () => {
  it('preserves non-LeetCode URLs and extracts handles only from LeetCode or bare inputs', () => {
    expect(normalizeCodingProfileUrl('https://codeforces.com/profile/aarav_s')).toEqual({
      url: 'https://codeforces.com/profile/aarav_s',
      error: null,
    });
    expect(normalizeCodingProfileUrl('https://aarav.dev/work')).toEqual({
      url: 'https://aarav.dev/work',
      error: null,
    });
    expect(normalizeCodingProfileUrl('codeforces.com/profile/aarav_s')).toEqual({
      url: 'https://codeforces.com/profile/aarav_s',
      error: null,
    });
    expect(normalizeCodingProfileUrl('aarav_s')).toEqual({
      url: 'https://leetcode.com/u/aarav_s',
      error: null,
    });
    expect(normalizeCodingProfileUrl('javascript:alert(1)').error).toBeTruthy();

    expect(extractLeetCodeHandle('https://codeforces.com/profile/aarav_s')).toBe('');
    expect(extractLeetCodeHandle('https://aarav.dev/work')).toBe('');
    expect(extractLeetCodeHandle('https://leetcode.com/u/aarav_s')).toBe('aarav_s');
    expect(extractLeetCodeHandle('aarav_s')).toBe('aarav_s');
  });
});

describe('Issue #87: /api/profile-review/analyze internal auth & URL integrity', () => {
  const originalSecret = process.env.INTERNAL_SERVICE_SECRET;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.INTERNAL_SERVICE_SECRET = 'svc-secret-xyz';
    hoisted.getUser.mockResolvedValue({ data: { user: null }, error: null });
    hoisted.profileSingle.mockResolvedValue({
      data: {
        id: 'student-42',
        email: 'aarav@example.com',
        display_name: 'Aarav',
        role: 'student',
        onboarding_completed_at: '2026-10-01T00:00:00.000Z',
        created_at: '2026-10-01T00:00:00.000Z',
        projects: [],
      },
      error: null,
    });
    hoisted.profileUpdate.mockResolvedValue({ error: null });
    hoisted.profileUpsert.mockResolvedValue({ error: null });
    hoisted.serviceRequest.mockResolvedValue({
      resume_review: null,
      github_review: null,
      linkedin_review: null,
      leetcode_review: null,
    });
  });

  afterEach(() => {
    process.env.INTERNAL_SERVICE_SECRET = originalSecret;
  });

  it('authorizes internal service calls without a user session and rejects invalid secret or missing userId', async () => {
    const missingUserReq = new Request('http://localhost:3000/api/profile-review/analyze', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer svc-secret-xyz',
      },
      body: JSON.stringify({}),
    });
    const missingUserRes = await analyzePost(missingUserReq);
    expect(missingUserRes.status).toBe(400);

    const badSecretReq = new Request('http://localhost:3000/api/profile-review/analyze', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer wrong-secret',
      },
      body: JSON.stringify({ userId: 'student-42' }),
    });
    const badSecretRes = await analyzePost(badSecretReq);
    expect(badSecretRes.status).toBe(401);

    const validReq = new Request('http://localhost:3000/api/profile-review/analyze', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer svc-secret-xyz',
      },
      body: JSON.stringify({
        userId: 'student-42',
        leetcodeUrl: 'https://codeforces.com/profile/aarav_s',
        codingProfileUrl: 'https://aarav.dev/work',
      }),
    });
    const validRes = await analyzePost(validReq);
    expect(validRes.status).toBe(200);

    const profilePatch = hoisted.profileUpdate.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(profilePatch.leetcode_url).toBe('https://codeforces.com/profile/aarav_s');
    expect(profilePatch.coding_profile_url).toBe('https://aarav.dev/work');

    const sentForm = hoisted.serviceRequest.mock.calls[0]?.[1]?.body as FormData;
    expect(sentForm.get('leetcode_url')).toBe('');
  });
});

describe('Issue #87: PdfDropzone & ResourcesPage DOCX + orphan cleanup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.state.user = { id: 'u1', email: 'u1@example.com', displayName: 'Aarav', role: 'student' };
    hoisted.state.profile = {
      id: 'u1',
      email: 'u1@example.com',
      displayName: 'Aarav',
      role: 'student',
      targetLocations: [],
      skills: [],
      projects: [],
      resumePdfPath: 'u1/resume.pdf',
      linkedinPdfPath: 'u1/linkedin.pdf',
    };
    hoisted.storageUpload.mockResolvedValue({ error: null });
    hoisted.storageRemove.mockResolvedValue({ error: null });
    hoisted.profileUpdate.mockResolvedValue({ error: null });
    hoisted.hydrateMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
  });

  it('supports allowDocx and cancel on PdfDropzone while keeping PDF-only default', () => {
    const onChange = vi.fn();
    const onClear = vi.fn();
    const docx = new File(['PK'], 'cv.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });

    const { rerender } = render(
      React.createElement(PdfDropzone, {
        label: 'LinkedIn',
        file: null,
        progress: 0,
        onChange,
      }),
    );

    const pdfOnlyInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(pdfOnlyInput, { target: { files: [docx] } });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText(/Only PDF/i)).toBeInTheDocument();

    rerender(
      React.createElement(PdfDropzone, {
        label: 'Resume',
        file: docx,
        progress: 0,
        allowDocx: true,
        onChange,
        onClear,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Resume selection' }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it('uploads .docx resume with DOCX content type, removes old .pdf, and warns on cleanup error', async () => {
    hoisted.storageRemove.mockResolvedValueOnce({ error: { message: 'remove failed' } });
    render(React.createElement(ResourcesPage));

    const docx = new File(['PK'], 'resume.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    const fileInputs = document.querySelectorAll('input[type="file"]');
    fireEvent.change(fileInputs[0] as HTMLInputElement, { target: { files: [docx] } });
    fireEvent.click(screen.getByRole('button', { name: /Save replacements/i }));

    await waitFor(() => {
      expect(hoisted.storageUpload).toHaveBeenCalledWith(
        'u1/resume.docx',
        docx,
        expect.objectContaining({
          contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          upsert: true,
        }),
      );
      expect(hoisted.storageRemove).toHaveBeenCalledWith(['u1/resume.pdf']);
      expect(screen.getByRole('status')).toHaveTextContent(/failed to remove old file\(s\): remove failed/i);
    });
  });
});

describe('Issue #87: ProfilePage dropzone drag-drop/cancel, delete errors, URLs, and save toast honesty', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.state.user = { id: 'u1', email: 'u1@example.com', displayName: 'Aarav', role: 'student' };
    hoisted.state.profile = {
      id: 'u1',
      email: 'u1@example.com',
      displayName: 'Aarav',
      targetRole: 'Backend Engineer',
      role: 'student',
      githubUsername: 'aarav',
      leetcodeUrl: 'https://codeforces.com/profile/aarav_s',
      resumePdfPath: 'u1/resume.pdf',
      projects: [],
    };
    hoisted.state.analysisStage = null;
    hoisted.getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
    hoisted.storageUpload.mockResolvedValue({ error: null });
    hoisted.storageRemove.mockResolvedValue({ error: null });
    hoisted.profileUpdate.mockResolvedValue({ error: null });
    hoisted.hydrateMock.mockResolvedValue(undefined);
    hoisted.analyzeMock.mockResolvedValue(true);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('supports drag-drop and cancel on resume dropzone', async () => {
    render(React.createElement(ProfilePage));
    const docx = new File(['PK'], 'dropped.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });

    const resumeLabel = screen.getByText('Upload New Resume (PDF / DOCX)');
    const dropTarget = resumeLabel.closest('div[role="button"]')?.parentElement as HTMLElement;
    fireEvent.dragOver(dropTarget);
    fireEvent.drop(dropTarget, { dataTransfer: { files: [docx] } });

    expect(await screen.findByText('dropped.docx')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel selected resume' }));
    expect(screen.getByText('Upload New Resume (PDF / DOCX)')).toBeInTheDocument();
  });

  it('surfaces error and avoids DB wipe when storage remove() fails during delete', async () => {
    hoisted.storageRemove.mockResolvedValueOnce({ error: { message: 'storage denied' } });
    render(React.createElement(ProfilePage));

    const deleteButtons = screen.getAllByRole('button', { name: /^Delete$/i });
    fireEvent.click(deleteButtons[0]);

    await waitFor(() => {
      expect(hoisted.toastError).toHaveBeenCalledWith('storage denied');
    });
    expect(hoisted.profileUpdate).not.toHaveBeenCalled();
    expect(hoisted.toastSuccess).not.toHaveBeenCalled();
  });

  it('preserves non-LeetCode URLs and warns (not success toast) when analyze() throws after save', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ success: true }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    hoisted.analyzeMock.mockRejectedValueOnce(new Error('analyzer crashed'));

    render(React.createElement(ProfilePage));
    fireEvent.click(screen.getByRole('button', { name: /Save Profile Changes/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/profile',
        expect.objectContaining({ method: 'PATCH' }),
      );
      expect(hoisted.toastWarning).toHaveBeenCalledWith(
        expect.stringContaining('analyzer crashed'),
      );
    });

    const sentPayload = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { leetcodeUrl: string };
    expect(sentPayload.leetcodeUrl).toBe('https://codeforces.com/profile/aarav_s');
    expect(hoisted.toastSuccess).not.toHaveBeenCalled();
  });

  it('shows warning toast when /api/profile reports partial save with dropped fields', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            success: true,
            partial: true,
            droppedFields: ['leetcode_url'],
            warnings: ['Saved other changes, but could not save leetcode_url because the database schema is missing those column(s).'],
          }),
          { status: 200 },
        ),
      ),
    );

    render(React.createElement(ProfilePage));
    fireEvent.click(screen.getByRole('button', { name: /Save Profile Changes/i }));

    await waitFor(() => {
      expect(hoisted.toastWarning).toHaveBeenCalledWith(expect.stringContaining('leetcode_url'));
    });
    expect(hoisted.toastSuccess).not.toHaveBeenCalled();
  });

  it('removes old .pdf extension when replacing resume with .docx via Manage Data', async () => {
    render(React.createElement(ProfilePage));
    const docx = new File(['PK'], 'new-resume.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });

    const directInput = document.getElementById('resume-file-input') as HTMLInputElement;
    fireEvent.change(directInput, { target: { files: [docx] } });

    await waitFor(() => {
      expect(hoisted.storageUpload).toHaveBeenCalledWith(
        'u1/resume.docx',
        docx,
        expect.objectContaining({
          contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        }),
      );
      expect(hoisted.storageRemove).toHaveBeenCalledWith(['u1/resume.pdf']);
    });
  });
});
