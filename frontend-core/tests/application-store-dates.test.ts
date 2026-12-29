import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const hoisted = vi.hoisted(() => ({
  insert: vi.fn(),
  update: vi.fn(),
  select: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('@/lib/toast', () => ({
  toast: {
    success: hoisted.toastSuccess,
    error: hoisted.toastError,
  },
}));

vi.mock('@/lib/supabase-client', () => ({
  isSupabaseConfigured: true,
  supabase: {
    from: (table: string) => {
      if (table !== 'application_tracker') {
        throw new Error(`Unexpected table ${table}`);
      }
      return {
        select: () => ({
          eq: () => ({
            order: () => hoisted.select(),
          }),
        }),
        insert: (payload: Record<string, unknown>) => ({
          select: () => ({
            single: () => hoisted.insert(payload),
          }),
        }),
        update: (payload: Record<string, unknown>) => ({
          eq: () => hoisted.update(payload),
        }),
      };
    },
  },
}));

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector: (state: { user: { id: string; email: string } }) => unknown) =>
    selector({ user: { id: 'student-1', email: 'student@example.com' } }),
}));

import {
  formatFollowUpDate,
  statusAppliedAt,
  useApplicationStore,
} from '@/stores/application-store';
import TrackerPage from '@/app/(dashboard)/tracker/page';

describe('Issue #44: manual application timestamptz formatting', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useApplicationStore.setState({
      applications: [],
      isHydrated: true,
      error: null,
    });
    hoisted.select.mockResolvedValue({ data: [], error: null });
    hoisted.insert.mockImplementation(async (payload: Record<string, unknown>) => ({
      data: payload,
      error: null,
    }));
    hoisted.update.mockResolvedValue({ error: null });
  });

  afterEach(() => {
    cleanup();
  });

  it('normalizes full ISO, date-only, blank, and saved applied_at values without double-appending', () => {
    expect(statusAppliedAt('saved', '2026-12-23T15:30:00.000Z')).toBeNull();
    expect(statusAppliedAt('applied', '2026-12-23T15:30:00.000Z')).toBe('2026-12-23T15:30:00.000Z');
    expect(statusAppliedAt('interview', '2026-12-23')).toBe('2026-12-23T00:00:00.000Z');

    const blankIso = statusAppliedAt('offer', '');
    expect(blankIso).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Number.isNaN(Date.parse(blankIso ?? ''))).toBe(false);

    expect(() => statusAppliedAt('applied', '2026-02-31')).toThrow('Invalid application date.');
    expect(() => statusAppliedAt('applied', 'not-a-date')).toThrow('Invalid application date.');

    expect(formatFollowUpDate(undefined)).toBeNull();
    expect(formatFollowUpDate('')).toBeNull();
    expect(formatFollowUpDate('2026-12-30')).toBe('2026-12-30T00:00:00.000Z');
    expect(formatFollowUpDate('2026-12-30T09:15:00.000Z')).toBe('2026-12-30T09:15:00.000Z');
    expect(() => formatFollowUpDate('2026-13-01')).toThrow('Invalid follow-up date.');
  });

  it('inserts a valid ISO timestamptz when adding a non-saved manual application with blank Date Applied', async () => {
    render(React.createElement(TrackerPage));

    fireEvent.click(await screen.findByRole('button', { name: /Add application/i }));
    fireEvent.change(screen.getByPlaceholderText('e.g. Stripe, Acme Corp'), {
      target: { value: 'Stripe' },
    });
    fireEvent.change(screen.getByPlaceholderText('e.g. Senior Frontend Engineer'), {
      target: { value: 'Software Engineer' },
    });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'applied' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Application' }));

    await waitFor(() => {
      expect(hoisted.insert).toHaveBeenCalledTimes(1);
    });

    const inserted = hoisted.insert.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(inserted.status).toBe('applied');
    expect(typeof inserted.applied_at).toBe('string');
    const appliedAt = String(inserted.applied_at);
    expect(appliedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(appliedAt.match(/T/g)).toHaveLength(1);
    expect(hoisted.toastSuccess).toHaveBeenCalledWith('Application added successfully.');
  });

  it('stores null applied_at when adding a saved application with blank Date Applied', async () => {
    await useApplicationStore.getState().addApplication({
      userId: 'student-1',
      company: 'Acme',
      jobTitle: 'Frontend Engineer',
      status: 'saved',
      applicationDate: '2026-12-23T15:30:00.000Z',
    });

    const inserted = hoisted.insert.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(inserted.applied_at).toBeNull();
  });

  it('rejects malformed dates before calling Supabase on updateApplication', async () => {
    useApplicationStore.setState({
      applications: [{
        id: 'app-1',
        userId: 'student-1',
        company: 'Acme',
        jobTitle: 'Backend Engineer',
        status: 'saved',
        applicationDate: '2026-12-23T15:30:00.000Z',
        createdAt: '2026-12-23T15:30:00.000Z',
      }],
    });

    await expect(
      useApplicationStore.getState().updateApplication('app-1', {
        status: 'applied',
        applicationDate: 'bad-date',
      }),
    ).rejects.toThrow('Invalid application date.');
    expect(hoisted.update).not.toHaveBeenCalled();
  });
});
