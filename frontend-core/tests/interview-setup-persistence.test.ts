import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  buildInterviewSetupHref,
  extractInterviewSetupDraft,
  resolveInitialInterviewSetup,
  resolveJobMetadataWithOverrides,
} from '@/lib/interview-config';
import { useLiveKitInterviewStore } from '@/stores/livekit-interview-store';

const hoisted = vi.hoisted(() => ({
  search: '',
  push: vi.fn(),
  hydrateProfile: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: hoisted.push }),
  useSearchParams: () => new URLSearchParams(hoisted.search),
}));

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector: (s: { user: { id: string; email: string } }) => unknown) =>
    selector({ user: { id: 'user-105', email: 'dev@example.com' } }),
}));

vi.mock('@/stores/profile-store', () => ({
  useProfileStore: (
    selector: (s: {
      profile: { targetRole: string; skills: string[]; isPremium: boolean; interviewCredits: number };
      hydrate: typeof hoisted.hydrateProfile;
    }) => unknown,
  ) =>
    selector({
      profile: {
        targetRole: 'Profile Default Role',
        skills: ['TypeScript'],
        isPremium: true,
        interviewCredits: 10,
      },
      hydrate: hoisted.hydrateProfile,
    }),
}));

vi.mock('@/lib/round-status', () => ({
  checkRound1Completed: vi.fn().mockResolvedValue(false),
}));

vi.mock('@/lib/livekit-session', async () => {
  const actual = await vi.importActual<typeof import('@/lib/livekit-session')>('@/lib/livekit-session');
  return {
    ...actual,
    createInterviewSession: vi.fn(),
    getLiveKitClientConfiguration: () => ({ url: 'wss://lk.example.com', status: 'ready' }),
  };
});

import ConfigureInterviewPage from '@/app/(dashboard)/dashboard/interview/page';

describe('interview setup draft helpers & override precedence (Issue #105)', () => {
  it('round-trips every setup field through extractInterviewSetupDraft and buildInterviewSetupHref', () => {
    const draft = extractInterviewSetupDraft({
      targetRole: 'Staff Backend Engineer',
      jobId: 'job_abc_123',
      config: {
        targetCompany: 'Override Corp',
        companyType: 'startup',
        experienceLevel: 'three_plus',
        difficulty: 'hard',
        durationMinutes: 20,
        customInstructions: 'Focus on distributed queues and idempotency.',
        jobDescription: 'Includes a live coding round.',
        topics: ['Queues', 'Postgres'],
        mode: 'text',
        provider: 'ollama_local',
        roundFormat: 'viva_only',
      },
    });

    const href = buildInterviewSetupHref(draft);
    const parsed = new URL(`http://localhost${href}`);
    expect(parsed.pathname).toBe('/dashboard/interview');
    expect(parsed.searchParams.get('role')).toBe('Staff Backend Engineer');
    expect(parsed.searchParams.get('company')).toBe('Override Corp');
    expect(parsed.searchParams.get('companyType')).toBe('startup');
    expect(parsed.searchParams.get('experienceLevel')).toBe('three_plus');
    expect(parsed.searchParams.get('difficulty')).toBe('hard');
    expect(parsed.searchParams.get('duration')).toBe('20');
    expect(parsed.searchParams.get('customInstructions')).toBe(
      'Focus on distributed queues and idempotency.',
    );
    expect(parsed.searchParams.get('jobId')).toBe('job_abc_123');
    expect(parsed.searchParams.get('skills')).toBe('Queues,Postgres');
    expect(parsed.searchParams.get('mode')).toBe('text');
    expect(parsed.searchParams.get('provider')).toBe('ollama_local');
    expect(parsed.searchParams.get('round')).toBe('viva_only');
  });

  it('restores saved edits on refresh of the same URL and prefers new query params on Practice Again', () => {
    const queryKey = 'role=Backend+Engineer&company=OldCo&jobId=job-1';
    const queryDraft = {
      targetRole: 'Backend Engineer',
      targetCompany: 'OldCo',
      jobId: 'job-1',
    };
    const storedDraft = {
      sourceQueryKey: queryKey,
      targetRole: 'Platform Engineer',
      targetCompany: 'EditedCo',
      companyType: 'product_based' as const,
      experienceLevel: 'one_to_three' as const,
      difficulty: 'hard' as const,
      durationMinutes: 20 as const,
      customInstructions: 'Ask about tracing.',
    };

    const onRefresh = resolveInitialInterviewSetup({
      queryKey,
      queryDraft,
      storedDraft,
    });
    expect(onRefresh.targetRole).toBe('Platform Engineer');
    expect(onRefresh.targetCompany).toBe('EditedCo');
    expect(onRefresh.companyType).toBe('product_based');
    expect(onRefresh.difficulty).toBe('hard');
    expect(onRefresh.durationMinutes).toBe(20);
    expect(onRefresh.customInstructions).toBe('Ask about tracing.');

    const onNewPracticeAgain = resolveInitialInterviewSetup({
      queryKey: 'role=SRE&company=NewCo&difficulty=easy',
      queryDraft: { targetRole: 'SRE', targetCompany: 'NewCo', difficulty: 'easy' },
      storedDraft,
    });
    expect(onNewPracticeAgain.targetRole).toBe('SRE');
    expect(onNewPracticeAgain.targetCompany).toBe('NewCo');
    expect(onNewPracticeAgain.difficulty).toBe('easy');

    const onBareRoute = resolveInitialInterviewSetup({
      queryKey: '',
      queryDraft: {},
      storedDraft,
      profileDefaults: { targetRole: 'Profile Role', skills: ['React'] },
    });
    expect(onBareRoute.targetCompany).toBe('EditedCo');
    expect(onBareRoute.targetRole).toBe('Platform Engineer');
  });

  it('keeps user targetCompany/targetRole overrides ahead of discovered_jobs defaults', () => {
    expect(
      resolveJobMetadataWithOverrides({
        requestedTitle: 'Custom Role',
        requestedCompany: 'Custom Employer',
        discoveredJob: { title: 'Job DB Title', company: 'Job DB Company' },
      }),
    ).toEqual({
      title: 'Custom Role',
      company: 'Custom Employer',
      companySource: 'user_override',
    });

    expect(
      resolveJobMetadataWithOverrides({
        requestedTitle: '   ',
        requestedCompany: '   ',
        discoveredJob: { title: 'Job DB Title', company: 'Job DB Company' },
      }),
    ).toEqual({
      title: 'Job DB Title',
      company: 'Job DB Company',
      companySource: 'discovered_job',
    });

    expect(
      resolveJobMetadataWithOverrides({
        requestedTitle: '',
        requestedCompany: '',
        discoveredJob: null,
      }),
    ).toEqual({
      title: 'Target Role',
      company: 'Target Company',
      companySource: 'default',
    });
  });

  it('ensures interview-session edge function applies user overrides before discovered_jobs', () => {
    const edgeFnPath = resolve(
      process.cwd(),
      'supabase/functions/interview-session/index.ts',
    );
    const source = readFileSync(edgeFnPath, 'utf8');
    expect(source).toContain('title: body.targetRole || job.title || "Target Role"');
    expect(source).toContain('company: body.targetCompany || job.company || "Target Company"');
  });
});

describe('livekit interview store metadata and draft persistence', () => {
  beforeEach(() => {
    localStorage.clear();
    useLiveKitInterviewStore.setState({
      currentInterview: null,
      setupDraft: null,
      isHydrated: false,
      isCreating: false,
      createError: null,
    });
  });

  it('retains setup overrides across startInterview, hydrate, reset, and completion without storing token', () => {
    const store = useLiveKitInterviewStore.getState();
    store.saveSetupDraft({
      sourceQueryKey: '',
      targetRole: 'Systems Engineer',
      targetCompany: 'Override Labs',
      companyType: 'startup',
      experienceLevel: 'one_to_three',
      difficulty: 'hard',
      durationMinutes: 20,
      customInstructions: 'Deep dive on networking.',
      jobId: 'job-9',
    });
    store.startInterview(
      'intv_105',
      'room_105',
      'Systems Engineer',
      'wss://lk.example.com',
      'header.payload.sig',
      20,
      ['Networking'],
      'voice',
      'cloud_api',
      {
        targetCompany: 'Override Labs',
        companyType: 'startup',
        experienceLevel: 'one_to_three',
        difficulty: 'hard',
        customInstructions: 'Deep dive on networking.',
        jobId: 'job-9',
      },
    );

    const savedSession = JSON.parse(
      localStorage.getItem('msot-v1-livekit-current-interview') || '{}',
    ) as Record<string, unknown>;
    expect(savedSession.token).toBe('');
    expect(savedSession.targetCompany).toBe('Override Labs');
    expect(savedSession.companyType).toBe('startup');
    expect(savedSession.experienceLevel).toBe('one_to_three');
    expect(savedSession.difficulty).toBe('hard');
    expect(savedSession.customInstructions).toBe('Deep dive on networking.');
    expect(savedSession.jobId).toBe('job-9');

    store.completeInterview();
    store.reset();
    store.hydrate();

    const rehydrated = useLiveKitInterviewStore.getState();
    expect(rehydrated.setupDraft?.targetCompany).toBe('Override Labs');
    expect(rehydrated.setupDraft?.customInstructions).toBe('Deep dive on networking.');
    expect(rehydrated.setupDraft?.durationMinutes).toBe(20);
  });
});

describe('ConfigureInterviewPage refresh persistence', () => {
  beforeEach(() => {
    localStorage.clear();
    hoisted.search = 'role=Backend+Engineer&company=OldCo&jobId=job-1';
    useLiveKitInterviewStore.setState({
      currentInterview: null,
      setupDraft: null,
      isHydrated: false,
      isCreating: false,
      createError: null,
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('keeps edited employer override and instructions across remount on the same job URL', async () => {
    const first = render(React.createElement(ConfigureInterviewPage));
    const companyInput = (await screen.findByLabelText(/Target company/i)) as HTMLInputElement;
    expect(companyInput.value).toBe('OldCo');

    fireEvent.change(companyInput, { target: { value: 'Edited Employer' } });
    fireEvent.change(screen.getByPlaceholderText(/Focus on role-specific scenarios/i), {
      target: { value: 'Focus on SQL indexing.' },
    });
    fireEvent.click(screen.getByRole('button', { name: '20 min' }));

    await waitFor(() => {
      const saved = useLiveKitInterviewStore.getState().setupDraft;
      expect(saved?.targetCompany).toBe('Edited Employer');
      expect(saved?.customInstructions).toBe('Focus on SQL indexing.');
      expect(saved?.durationMinutes).toBe(20);
    });

    first.unmount();
    useLiveKitInterviewStore.setState({ setupDraft: null, isHydrated: false });

    render(React.createElement(ConfigureInterviewPage));
    await waitFor(() => {
      expect(
        (screen.getByLabelText(/Target company/i) as HTMLInputElement).value,
      ).toBe('Edited Employer');
      expect(
        (screen.getByPlaceholderText(/Focus on role-specific scenarios/i) as HTMLTextAreaElement).value,
      ).toBe('Focus on SQL indexing.');
    });
    expect(screen.getByText('Practice setup for Edited Employer')).toBeTruthy();
  });
});
