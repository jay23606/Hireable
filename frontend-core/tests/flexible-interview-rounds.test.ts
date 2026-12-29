import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  detectJdRoundSignal,
  isEngineeringRole,
  resolveRoundFormatPlan,
  shouldAllowDirectCoding,
  shouldShowCodingFollowUp,
} from '@/lib/interview-config';
import {
  buildInterviewQuestionPlan,
  getConversationalClosing,
  getConversationalGreeting,
  getConversationalTransition,
  getRoleDomain,
} from '@/lib/voice-speech-engine';

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  serviceRequest: vi.fn(),
  from: vi.fn(),
}));

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: { getUser: hoisted.getUser },
  }),
}));

vi.mock('@/lib/supabase-service-server', () => ({
  createSupabaseServiceClient: () => ({
    from: hoisted.from,
  }),
}));

vi.mock('@/lib/backend-services', () => ({
  getOptionalInterviewBaseUrl: () => 'http://localhost:8000',
  serviceRequest: hoisted.serviceRequest,
}));

import { GET as codingGet, POST as codingPost } from '@/app/api/interview/coding/route';

describe('flexible interview round planning (Issue #106)', () => {
  it('detects JD round signals and honors user overrides', () => {
    expect(detectJdRoundSignal('No live coding; panel case study only.')).toBe('no_coding');
    expect(detectJdRoundSignal('Includes a HackerRank coding test.')).toBe('coding_stated');
    expect(detectJdRoundSignal('System design interview plus live coding round.')).toBe('viva_then_coding');
    expect(detectJdRoundSignal('Owns stakeholder communication and reporting.')).toBe('none');

    const vivaOverride = resolveRoundFormatPlan({
      targetRole: 'Backend Engineer',
      roundFormat: 'viva_only',
      jobDescription: 'Includes a live coding round.',
      durationMinutes: 15,
    });
    expect(vivaOverride.resolvedMode).toBe('viva_only');
    expect(vivaOverride.includeCoding).toBe(false);
    expect(vivaOverride.source).toBe('user_override');
    expect(vivaOverride.questionCounts).toEqual({ technical: 4, project: 1, hr: 1 });

    const directOverride = resolveRoundFormatPlan({
      targetRole: 'Backend Engineer',
      roundFormat: 'coding_only',
      durationMinutes: 20,
    });
    expect(directOverride.resolvedMode).toBe('coding_only');
    expect(directOverride.allowDirectCoding).toBe(true);
    expect(directOverride.questionCounts).toEqual({ technical: 6, project: 2, hr: 1 });
  });

  it('defaults non-engineering roles to viva-only and surfaces choices when engineering JD is uncertain', () => {
    expect(isEngineeringRole('Accounts Intern')).toBe(false);
    expect(isEngineeringRole('Backend Engineer')).toBe(true);

    const nonCode = resolveRoundFormatPlan({
      targetRole: 'Accounts Intern',
      roundFormat: 'auto',
      jobDescription: '',
    });
    expect(nonCode.resolvedMode).toBe('viva_only');
    expect(nonCode.includeCoding).toBe(false);
    expect(nonCode.needsUserChoice).toBe(false);

    const uncertainEng = resolveRoundFormatPlan({
      targetRole: 'Backend Engineer',
      roundFormat: 'auto',
      jobDescription: '',
    });
    expect(uncertainEng.resolvedMode).toBe('uncertain');
    expect(uncertainEng.needsUserChoice).toBe(true);
    expect(uncertainEng.reason).toContain('do not assume a two-round company process');

    const statedCoding = resolveRoundFormatPlan({
      targetRole: 'Backend Engineer',
      roundFormat: 'auto',
      jobDescription: 'Process includes a live coding round.',
    });
    expect(statedCoding.resolvedMode).toBe('coding_only');
    expect(statedCoding.allowDirectCoding).toBe(true);
  });

  it('controls results coding CTA and snapshot visibility accurately', () => {
    expect(
      shouldShowCodingFollowUp({
        targetRole: 'Backend Engineer',
        config: { roundFormat: 'viva_only', includeCoding: false },
      })
    ).toEqual({
      mode: 'viva_only',
      showCodingPrompt: false,
      showCodeSnapshot: false,
      isVivaOnly: true,
      isCodingOnly: false,
    });

    expect(
      shouldShowCodingFollowUp({
        targetRole: 'Accounts Intern',
        config: {},
      }).showCodingPrompt
    ).toBe(false);

    expect(
      shouldShowCodingFollowUp({
        targetRole: 'Backend Engineer',
        config: { roundFormat: 'viva_then_coding' },
      })
    ).toEqual({
      mode: 'viva_then_coding',
      showCodingPrompt: true,
      showCodeSnapshot: true,
      isVivaOnly: false,
      isCodingOnly: false,
    });

    expect(shouldAllowDirectCoding({ directParam: '1' })).toBe(true);
    expect(shouldAllowDirectCoding({ jobDescription: 'Includes a DSA round.' })).toBe(true);
    expect(shouldAllowDirectCoding({ jobDescription: 'No coding required.' })).toBe(false);
  });
});

describe('non-engineering voice pools and neutral round copy', () => {
  it('routes non-engineering roles away from system_design fallback pool', () => {
    expect(getRoleDomain('Accounts Intern')).toBe('finance');
    expect(getRoleDomain('HR Specialist')).toBe('hr_people');
    expect(getRoleDomain('Product Manager')).toBe('product');
    expect(getRoleDomain('Marketing Associate')).toBe('marketing_sales');
    expect(getRoleDomain('Operations Coordinator')).toBe('operations');
    expect(getRoleDomain('Business Analyst')).toBe('business');
    expect(getRoleDomain('UX Researcher')).toBe('design');
    expect(getRoleDomain('Backend Engineer')).toBe('backend');
    expect(getRoleDomain('Software Engineer')).toBe('system_design');

    const financePlan = buildInterviewQuestionPlan('Accounts Intern');
    expect(financePlan.length).toBeGreaterThan(0);
    expect(financePlan.some((item) => item.id.startsWith('fin-'))).toBe(true);
  });

  it('omits hardcoded Round 1 / Round 2 / Monaco IDE prompts when coding is not enabled', () => {
    const greeting = getConversationalGreeting('Accounts Intern', { roundFormat: 'viva_only' });
    const transition = getConversationalTransition(4, 5, { roundFormat: 'viva_only' });
    const closing = getConversationalClosing({ roundFormat: 'viva_only' });

    for (const copy of [greeting, transition, closing]) {
      expect(copy).not.toContain('Round 1');
      expect(copy).not.toContain('Round 2');
      expect(copy).not.toContain('Monaco IDE');
    }

    expect(getConversationalClosing({ roundFormat: 'viva_then_coding' })).toContain('Coding IDE');
  });
});

describe('/api/interview/coding direct access gating', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.getUser.mockResolvedValue({
      data: { user: { id: 'user-106' } },
      error: null,
    });
    hoisted.from.mockReturnValue({
      select: () => ({
        or: () => ({
          eq: () => ({
            limit: async () => ({ data: [], error: null }),
          }),
        }),
      }),
    });
    hoisted.serviceRequest.mockRejectedValue(new Error('offline'));
  });

  it('keeps default GET locked without viva or direct access', async () => {
    const res = await codingGet(new Request('http://localhost/api/interview/coding'));
    expect(res.status).toBe(403);
    const body = (await res.json()) as { round1_completed: boolean; direct_access: boolean };
    expect(body.round1_completed).toBe(false);
    expect(body.direct_access).toBe(false);
  });

  it('allows direct GET with direct=1 or coding JD and keeps round1_completed honest', async () => {
    const res = await codingGet(
      new Request('http://localhost/api/interview/coding?direct=1&roundMode=coding_only')
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      round1_completed: boolean;
      direct_access: boolean;
      problems: unknown[];
    };
    expect(body.round1_completed).toBe(false);
    expect(body.direct_access).toBe(true);
    expect(body.problems.length).toBeGreaterThan(0);

    const jdRes = await codingGet(
      new Request('http://localhost/api/interview/coding?jd=Includes%20a%20live%20coding%20round')
    );
    expect(jdRes.status).toBe(200);
  });

  it('allows POST run with allow_direct=true without prior viva', async () => {
    const req = new Request('http://localhost/api/interview/coding', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'run',
        allow_direct: true,
        problem_id: 'two_sum',
        language: 'javascript',
        code: 'function twoSum(nums, target) { return [0, 1]; }',
      }),
    });
    const res = await codingPost(req);
    expect(res.status).toBe(200);
  });
});
