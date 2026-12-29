import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  buildPreviewQuestions,
  countExtractedFacts,
  extractJdFacts,
  verifySourcePhrase,
} from '@/lib/jd-extraction';
import { parseConversationalIntent } from '@/lib/intake-intent';
import { STANDARD_ROLES } from '@/lib/roles';
import { RoleCombobox } from '@/components/interview/RoleCombobox';
import { POST as parseIntentPost } from '@/app/api/profile/parse-intent/route';

const hoisted = vi.hoisted(() => ({
  push: vi.fn(),
  createInterviewSession: vi.fn(),
  hydrateProfile: vi.fn().mockResolvedValue(undefined),
  hydrateApplications: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: hoisted.push }),
  useSearchParams: () => new URLSearchParams(''),
}));

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector: (s: { user: { id: string; email: string } }) => unknown) =>
    selector({ user: { id: 'user-104', email: 'priya@example.com' } }),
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
        targetRole: '',
        skills: [],
        isPremium: false,
        interviewCredits: 3,
      },
      hydrate: hoisted.hydrateProfile,
    }),
}));

vi.mock('@/stores/application-store', () => ({
  useApplicationStore: Object.assign(
    (selector: (s: { applications: never[] }) => unknown) => selector({ applications: [] }),
    { getState: () => ({ hydrate: hoisted.hydrateApplications }) },
  ),
}));

vi.mock('@/lib/round-status', () => ({
  checkRound1Completed: vi.fn().mockResolvedValue(false),
}));

vi.mock('@/lib/livekit-session', async () => {
  const actual = await vi.importActual<typeof import('@/lib/livekit-session')>('@/lib/livekit-session');
  return {
    ...actual,
    createInterviewSession: hoisted.createInterviewSession,
    getLiveKitClientConfiguration: () => ({ url: 'wss://lk.example.com', status: 'ready' }),
  };
});

import ConfigureInterviewPage from '@/app/(dashboard)/dashboard/interview/page';
import { useLiveKitInterviewStore } from '@/stores/livekit-interview-store';

const PINE_BOOKS_JD = `Hiring Accounts Intern at Pine Books in Mumbai
Company Type: Publishing house
Experience: 0-1 years
Location: Mumbai (Hybrid)
Responsibilities:
- Reconcile vendor invoices and monthly ledgers
- Prepare weekly GST summary sheets
Requirements:
- Proficiency in Excel and Tally
- Attention to numeric accuracy
Preferred:
- Exposure to Zoho Books
Interview process:
- Panel interview (no coding round)`;

describe('10-field JD extraction with verbatim provenance and unknowns (Issue #104)', () => {
  it('extracts bare "Accounts Intern" instead of returning {} and marks unknown facts explicitly', () => {
    const facts = extractJdFacts('Accounts Intern');
    expect(facts.role).toEqual({
      value: 'Accounts Intern',
      status: 'extracted',
      sourcePhrase: 'Accounts Intern',
    });
    expect(facts.seniority.value).toBe('intern');
    expect(facts.company.status).toBe('unknown');
    expect(facts.company.value).toBeNull();
    expect(facts.location.status).toBe('unknown');
    expect(facts.rounds.status).toBe('unknown');
    const counts = countExtractedFacts(facts);
    expect(counts.total).toBe(10);
    expect(counts.unknown).toBe(8);
  });

  it('does not capture "Priya looking" or trailing "role" in conversational input', () => {
    const facts = extractJdFacts('Hi, I am Priya looking for a Backend Engineer role');
    expect(facts.role.value).toBe('Backend Engineer');
    expect(facts.role.value).not.toMatch(/priya|looking|role/i);
    expect(facts.role.sourcePhrase).toBe('Backend Engineer');
  });

  it('extracts all 10 facts with verbatim source phrases from the Pine Books JD', () => {
    const facts = extractJdFacts(PINE_BOOKS_JD);
    expect(facts.role.value).toBe('Accounts Intern');
    expect(facts.company.value).toBe('Pine Books');
    expect(facts.companyType.value).toBe('other');
    expect(facts.seniority.value).toBe('intern');
    expect(facts.experienceRange.value).toBe('0-1 years');
    expect(facts.location.value).toBe('Mumbai (Hybrid)');
    expect(facts.responsibilities.value).toContain('Reconcile vendor invoices and monthly ledgers');
    expect(facts.essentialRequirements.value).toContain('Proficiency in Excel and Tally');
    expect(facts.preferredRequirements.value).toContain('Exposure to Zoho Books');
    expect(facts.rounds.value?.join(' ')).toMatch(/no coding/i);

    for (const fact of Object.values(facts)) {
      expect(fact.status).toBe('extracted');
      expect(verifySourcePhrase(PINE_BOOKS_JD, fact.sourcePhrase)).toBe(fact.sourcePhrase);
    }
  });

  it('rejects fabricated provenance strings', () => {
    expect(verifySourcePhrase('Accounts Intern at Pine Books', 'Software Architect at Google')).toBeNull();
  });

  it('builds role-matched preview questions without coding prompts for viva_only', () => {
    const facts = extractJdFacts(PINE_BOOKS_JD);
    const questions = buildPreviewQuestions({
      targetRole: 'Accounts Intern',
      topics: ['Excel'],
      jdFacts: facts,
      roundFormat: 'viva_only',
      durationMinutes: 15,
      difficulty: 'medium',
    });
    expect(questions.length).toBeGreaterThanOrEqual(4);
    expect(questions.some((q) => q.source === 'jd_requirement')).toBe(true);
    expect(questions.some((q) => /monaco|coding ide|leetcode/i.test(q.text))).toBe(false);
  });
});

describe('/api/profile/parse-intent and parseConversationalIntent', () => {
  beforeEach(() => {
    delete process.env.GROQ_API_KEY;
    delete process.env.OPENAI_API_KEY;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns 400 on invalid JSON body', async () => {
    const req = new Request('http://localhost/api/profile/parse-intent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    const res = await parseIntentPost(req);
    expect(res.status).toBe(400);
  });

  it('returns all 10 jdFacts for bare Accounts Intern and Pine Books JD', async () => {
    const req = new Request('http://localhost/api/profile/parse-intent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: PINE_BOOKS_JD }),
    });
    const res = await parseIntentPost(req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      extracted: { targetRole?: string };
      jdFacts: { company: { value: string | null }; role: { value: string | null } };
    };
    expect(body.extracted.targetRole).toBe('Accounts Intern');
    expect(body.jdFacts.role.value).toBe('Accounts Intern');
    expect(body.jdFacts.company.value).toBe('Pine Books');
  });

  it('falls back to deterministic 10-field extraction in parseConversationalIntent', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const result = await parseConversationalIntent('Accounts Intern', {});
    expect(result.extracted.targetRole).toBe('Accounts Intern');
    expect(result.jdFacts.role.value).toBe('Accounts Intern');
    expect(result.jdFacts.company.status).toBe('unknown');
  });
});

describe('expanded STANDARD_ROLES and RoleCombobox search preservation', () => {
  it('includes non-engineering placement roles and preserves typed search text on Other', () => {
    expect(STANDARD_ROLES).toContain('Accounts Intern');
    expect(STANDARD_ROLES).toContain('Financial Analyst');
    expect(STANDARD_ROLES).toContain('HR Specialist');

    const handleChange = vi.fn();
    render(React.createElement(RoleCombobox, { value: 'Backend Developer', onChange: handleChange }));
    fireEvent.click(screen.getByRole('button', { name: /Backend Developer/i }));
    const search = screen.getByPlaceholderText('Search roles...');
    fireEvent.change(search, { target: { value: 'Treasury Analyst' } });
    fireEvent.click(screen.getByRole('option', { name: /Use custom role: "Treasury Analyst"/i }));
    expect(handleChange).toHaveBeenCalledWith('Treasury Analyst');
  });
});

describe('ConfigureInterviewPage JD paste intake and pre-start preview', () => {
  beforeEach(() => {
    localStorage.clear();
    hoisted.createInterviewSession.mockReset();
    hoisted.createInterviewSession.mockResolvedValue({
      interviewId: 'intv_104',
      roomName: 'room_104',
      serverUrl: 'wss://lk.example.com',
      token: 'a.b.c',
    });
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
    vi.restoreAllMocks();
  });

  it('extracts 10 facts, shows editable preview without consuming a credit, and only starts on confirm', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    render(React.createElement(ConfigureInterviewPage));

    fireEvent.click(screen.getByTestId('intake-tab-jd'));
    fireEvent.change(screen.getByTestId('intake-jd-textarea'), {
      target: { value: PINE_BOOKS_JD },
    });
    fireEvent.click(screen.getByTestId('analyze-intake-button'));

    await waitFor(() => {
      expect(screen.getByTestId('jd-facts-panel')).toBeTruthy();
      expect(screen.getByTestId('jd-fact-company').textContent).toContain('Pine Books');
      expect(screen.getByTestId('jd-fact-role').textContent).toContain('Accounts Intern');
    });

    // Clicking Preview must NOT create a session or burn a credit
    fireEvent.click(screen.getByTestId('start-interview-button'));
    expect(hoisted.createInterviewSession).not.toHaveBeenCalled();
    expect(screen.getByTestId('interview-plan-preview')).toBeTruthy();
    expect(screen.getByText(/Uses 1 interview credit/i)).toBeTruthy();

    // Edit question 1 and add a custom question
    const q1 = screen.getByLabelText('Question 1');
    fireEvent.change(q1, { target: { value: 'Walk through your GST reconciliation workflow.' } });
    fireEvent.change(screen.getByPlaceholderText(/Add a custom question/i), {
      target: { value: 'How do you catch duplicate vendor invoices?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    // Confirm starts the interview once with edited preview plan included
    fireEvent.click(screen.getByTestId('confirm-start-interview-button'));
    await waitFor(() => {
      expect(hoisted.createInterviewSession).toHaveBeenCalledTimes(1);
    });
    const sentRequest = hoisted.createInterviewSession.mock.calls[0][0] as {
      targetRole: string;
      targetCompany: string;
      roundFormat: string;
      customInstructions: string;
    };
    expect(sentRequest.targetRole).toBe('Accounts Intern');
    expect(sentRequest.targetCompany).toBe('Pine Books');
    expect(sentRequest.roundFormat).toBe('viva_only');
    expect(sentRequest.customInstructions).toContain('Walk through your GST reconciliation workflow.');
    expect(sentRequest.customInstructions).toContain('How do you catch duplicate vendor invoices?');
  });
});
