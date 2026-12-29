import { describe, expect, it, vi, beforeEach } from 'vitest';
import { GET, PATCH, POST } from '@/app/api/profile/route';

const mockGetUser = vi.fn();
const mockAdminUpdate = vi.fn();
const mockAdminUpsert = vi.fn();
const mockAdminSelect = vi.fn();

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: {
      getUser: mockGetUser,
    },
  }),
}));

vi.mock('@/lib/supabase-server', () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      if (table === 'profiles') {
        return {
          update: (payload: Record<string, unknown>) => ({
            eq: (_col: string, _val: string) => mockAdminUpdate(payload),
          }),
          upsert: (payload: Record<string, unknown>, opts?: { onConflict: string }) =>
            mockAdminUpsert(payload, opts),
          select: (_cols: string) => ({
            eq: (_col: string, _val: string) => ({
              maybeSingle: () => mockAdminSelect(),
            }),
          }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
  }),
}));

describe('Profile API Route (/api/profile)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects unauthenticated requests with 401', async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });

    const req = new Request('http://localhost:3000/api/profile', {
      method: 'GET',
    });
    const res = await GET();
    expect(res.status).toBe(401);

    const patchReq = new Request('http://localhost:3000/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Test User' }),
    });
    const patchRes = await PATCH(patchReq);
    expect(patchRes.status).toBe(401);
  });

  it('safely strips undefined and unrecognized fields during PATCH update', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'usr-123' } } });
    mockAdminUpdate.mockResolvedValue({ error: null });
    mockAdminSelect.mockResolvedValue({
      data: {
        id: 'usr-123',
        display_name: 'Jane Doe',
        target_role: 'Full Stack Engineer',
        github_username: 'janedoe',
        leetcode_url: 'https://leetcode.com/u/janedoe',
        linkedin_text: 'Engineering lead',
      },
    });

    const dirtyPayload = {
      displayName: 'Jane Doe',
      targetRole: 'Full Stack Engineer',
      githubUsername: 'janedoe',
      leetcodeUrl: 'https://leetcode.com/u/janedoe',
      linkedinText: 'Engineering lead',
      unrecognizedField1: 'MALICIOUS_INJECTION',
      unknownStateObj: { foo: 'bar' },
      undefinedParam: undefined,
    };

    const req = new Request('http://localhost:3000/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(dirtyPayload),
    });

    const res = await PATCH(req);
    expect(res.status).toBe(200);

    const data = await res.json();
    expect(data.success).toBe(true);

    // Verify sanitizeProfilePayload stripped out unrecognized fields
    const passedUpdate = mockAdminUpdate.mock.calls[0][0];
    expect(passedUpdate.display_name).toBe('Jane Doe');
    expect(passedUpdate.target_role).toBe('Full Stack Engineer');
    expect(passedUpdate.github_username).toBe('janedoe');
    expect(passedUpdate.leetcode_url).toBe('https://leetcode.com/u/janedoe');
    expect(passedUpdate.linkedin_text).toBe('Engineering lead');
    expect(passedUpdate.unrecognizedField1).toBeUndefined();
    expect(passedUpdate.unknownStateObj).toBeUndefined();
    expect(passedUpdate.undefinedParam).toBeUndefined();
  });

  it('retries without leetcode_url if database schema column is missing (PGRST204)', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'usr-123' } } });

    // First call fails with missing leetcode_url column error
    mockAdminUpdate
      .mockResolvedValueOnce({
        error: {
          code: 'PGRST204',
          message: "Could not find the 'leetcode_url' column of 'profiles' in the schema cache",
        },
      })
      .mockResolvedValueOnce({ error: null }); // Retry succeeds

    mockAdminSelect.mockResolvedValue({
      data: {
        id: 'usr-123',
        display_name: 'Jane Doe',
        target_role: 'SDE',
      },
    });

    const req = new Request('http://localhost:3000/api/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        displayName: 'Jane Doe',
        targetRole: 'SDE',
        leetcodeUrl: 'https://leetcode.com/u/janedoe',
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);

    // Initial update had leetcode_url
    expect(mockAdminUpdate.mock.calls[0][0].leetcode_url).toBe('https://leetcode.com/u/janedoe');
    // Fallback retry stripped leetcode_url
    expect(mockAdminUpdate.mock.calls[1][0].leetcode_url).toBeUndefined();
    expect(mockAdminUpdate.mock.calls[1][0].display_name).toBe('Jane Doe');

    const body = (await res.json()) as {
      partial?: boolean;
      droppedFields?: string[];
      warnings?: string[];
    };
    expect(body.partial).toBe(true);
    expect(body.droppedFields).toEqual(['leetcode_url']);
    expect(body.warnings?.[0]).toContain('leetcode_url');
  });

  it('rejects empty displayName with 400 and persists cleared targetRole as null', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'usr-123' } } });

    const emptyNameReq = new Request('http://localhost:3000/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: '   ' }),
    });
    const emptyNameRes = await PATCH(emptyNameReq);
    expect(emptyNameRes.status).toBe(400);
    expect(mockAdminUpdate).not.toHaveBeenCalled();

    mockAdminUpdate.mockResolvedValueOnce({ error: null });
    mockAdminSelect.mockResolvedValueOnce({
      data: {
        id: 'usr-123',
        display_name: 'Jane Doe',
        target_role: null,
      },
    });
    const clearRoleReq = new Request('http://localhost:3000/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetRole: '   ' }),
    });
    const clearRoleRes = await PATCH(clearRoleReq);
    expect(clearRoleRes.status).toBe(200);
    expect(mockAdminUpdate.mock.calls[0][0].target_role).toBeNull();
  });

  it('preserves non-LeetCode coding URLs and rejects invalid URL schemes', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'usr-123' } } });
    mockAdminUpdate.mockResolvedValueOnce({ error: null });
    mockAdminSelect.mockResolvedValueOnce({
      data: {
        id: 'usr-123',
        display_name: 'Aarav',
        leetcode_url: 'https://codeforces.com/profile/aarav_s',
        coding_profile_url: 'https://aarav.dev/work',
      },
    });

    const validReq = new Request('http://localhost:3000/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        leetcodeUrl: 'https://codeforces.com/profile/aarav_s',
        codingProfileUrl: 'https://aarav.dev/work',
      }),
    });
    const validRes = await PATCH(validReq);
    expect(validRes.status).toBe(200);
    expect(mockAdminUpdate.mock.calls[0][0].leetcode_url).toBe('https://codeforces.com/profile/aarav_s');
    expect(mockAdminUpdate.mock.calls[0][0].coding_profile_url).toBe('https://aarav.dev/work');

    const badReq = new Request('http://localhost:3000/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leetcodeUrl: 'javascript:alert(1)' }),
    });
    const badRes = await PATCH(badReq);
    expect(badRes.status).toBe(400);
  });

  it('fails with 500 when missing column leaves no user edits or error is unrelated', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'usr-123' } } });

    mockAdminUpdate.mockResolvedValueOnce({
      error: {
        code: 'PGRST204',
        message: "Could not find the 'leetcode_url' column of 'profiles' in the schema cache",
      },
    });
    const onlyOptionalReq = new Request('http://localhost:3000/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leetcodeUrl: 'https://leetcode.com/u/janedoe' }),
    });
    const onlyOptionalRes = await PATCH(onlyOptionalReq);
    expect(onlyOptionalRes.status).toBe(500);
    expect(mockAdminUpdate).toHaveBeenCalledTimes(1);

    mockAdminUpdate.mockResolvedValueOnce({
      error: {
        code: '23502',
        message: 'null value in column "display_name" violates not-null constraint',
      },
    });
    const unrelatedReq = new Request('http://localhost:3000/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        displayName: 'Jane',
        leetcodeUrl: 'https://leetcode.com/u/janedoe',
      }),
    });
    const unrelatedRes = await PATCH(unrelatedReq);
    expect(unrelatedRes.status).toBe(500);
    expect(mockAdminUpdate).toHaveBeenCalledTimes(2);
  });

  it('fails with 500 when fallback upsert retry fails instead of reporting success', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'usr-new', email: 'new@example.com' } } });
    mockAdminUpdate.mockResolvedValueOnce({ error: null });
    mockAdminSelect.mockResolvedValueOnce({ data: null });
    mockAdminUpsert
      .mockResolvedValueOnce({
        error: {
          code: 'PGRST204',
          message: "Could not find the 'linkedin_text' column of 'profiles' in the schema cache",
        },
      })
      .mockResolvedValueOnce({
        error: {
          code: '23505',
          message: 'duplicate key value violates unique constraint',
        },
      });

    const req = new Request('http://localhost:3000/api/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        displayName: 'New User',
        linkedinText: 'Engineer',
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(500);
    expect(mockAdminUpsert).toHaveBeenCalledTimes(2);
    expect(mockAdminUpsert.mock.calls[1][0].linkedin_text).toBeUndefined();
    expect(mockAdminUpsert.mock.calls[1][0].display_name).toBe('New User');
  });

  it('strips only the specific missing optional column and preserves other optional columns', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'usr-123' } } });
    mockAdminUpdate
      .mockResolvedValueOnce({
        error: {
          code: 'PGRST204',
          message: "Could not find the 'coding_profile_url' column of 'profiles' in the schema cache",
        },
      })
      .mockResolvedValueOnce({ error: null });
    mockAdminSelect.mockResolvedValueOnce({
      data: {
        id: 'usr-123',
        display_name: 'Jane',
        leetcode_url: 'https://leetcode.com/u/janedoe',
        linkedin_text: 'Bio',
      },
    });

    const req = new Request('http://localhost:3000/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        displayName: 'Jane',
        leetcodeUrl: 'https://leetcode.com/u/janedoe',
        codingProfileUrl: 'https://codeforces.com/profile/jane',
        linkedinText: 'Bio',
      }),
    });
    const res = await PATCH(req);
    expect(res.status).toBe(200);
    expect(mockAdminUpdate.mock.calls[1][0].coding_profile_url).toBeUndefined();
    expect(mockAdminUpdate.mock.calls[1][0].leetcode_url).toBe('https://leetcode.com/u/janedoe');
    expect(mockAdminUpdate.mock.calls[1][0].linkedin_text).toBe('Bio');
  });
});
