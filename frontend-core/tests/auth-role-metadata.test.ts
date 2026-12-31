import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  getSession: vi.fn(),
  upsert: vi.fn(),
  maybeSingle: vi.fn(),
}));

vi.mock('@/lib/supabase-client', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      getSession: hoisted.getSession,
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: hoisted.maybeSingle,
        }),
      }),
      upsert: hoisted.upsert,
    }),
  },
}));

vi.mock('@/lib/client-cleanup', () => ({
  clearUserBrowserState: vi.fn().mockResolvedValue(undefined),
}));

import { useAuthStore } from '@/stores/auth-store';

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({
    user: null,
    isPreview: true,
    isGuest: true,
    isHydrated: true,
    isLoading: false,
    error: null,
  });
});

describe('Issue #141: authoritative profile role resolution', () => {
  it('fails closed to student when fetchProfile fails even if auth metadata claims admin', async () => {
    hoisted.getSession.mockResolvedValue({
      data: {
        session: {
          user: {
            id: 'user-1',
            email: 'candidate@example.com',
            user_metadata: { display_name: 'Candidate', role: 'admin' },
            app_metadata: { role: 'admin' },
            created_at: '2026-01-01T00:00:00.000Z',
          },
        },
      },
    });
    hoisted.maybeSingle.mockResolvedValue({
      data: null,
      error: { message: 'temporary profiles outage', code: '500' },
    });
    hoisted.upsert.mockResolvedValue({ error: null });

    const profile = await useAuthStore.getState().refreshUser();

    expect(profile?.role).toBe('student');
    expect(useAuthStore.getState().user?.role).toBe('student');
    expect(hoisted.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user-1', role: 'student' }),
      { onConflict: 'id', ignoreDuplicates: true },
    );
  });

  it('preserves admin role when public.profiles authoritatively returns admin', async () => {
    hoisted.getSession.mockResolvedValue({
      data: {
        session: {
          user: {
            id: 'admin-1',
            email: 'faculty@institution.edu',
            user_metadata: { display_name: 'Dr Rao' },
            created_at: '2026-01-01T00:00:00.000Z',
          },
        },
      },
    });
    hoisted.maybeSingle.mockResolvedValue({
      data: {
        id: 'admin-1',
        email: 'faculty@institution.edu',
        display_name: 'Dr Rao',
        role: 'admin',
        created_at: '2026-01-01T00:00:00.000Z',
      },
      error: null,
    });

    const profile = await useAuthStore.getState().refreshUser();

    expect(profile?.role).toBe('admin');
    expect(useAuthStore.getState().user?.role).toBe('admin');
    expect(hoisted.upsert).not.toHaveBeenCalled();
  });
});
