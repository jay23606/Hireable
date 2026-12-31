import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const hoisted = vi.hoisted(() => ({
  replace: vi.fn(),
  hydrate: vi.fn(),
  isTourCompleted: vi.fn(() => false),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: hoisted.replace, push: vi.fn(), prefetch: vi.fn() }),
}));

vi.mock('@/components/brand/hireable-logo', () => ({
  HireableLogo: () => React.createElement('span', { 'data-testid': 'logo' }),
}));

vi.mock('@/components/IntroSequence', () => ({
  IntroSequence: ({ open, onClose }: { open?: boolean; onClose?: () => void }) =>
    open
      ? React.createElement(
          'div',
          { role: 'dialog', 'aria-label': 'Product tour' },
          React.createElement('button', { type: 'button', onClick: onClose }, 'Close tour'),
        )
      : null,
}));

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector: (state: { user: null; isHydrated: true; hydrate: typeof hoisted.hydrate }) => unknown) =>
    selector({ user: null, isHydrated: true, hydrate: hoisted.hydrate }),
}));

vi.mock('@/lib/tour-storage', () => ({
  isTourCompleted: () => hoisted.isTourCompleted(),
}));

import NotFound from '@/app/not-found';
import Home from '@/app/page';

beforeEach(() => {
  vi.clearAllMocks();
  hoisted.isTourCompleted.mockReturnValue(false);
});

afterEach(cleanup);

describe('Issue #146: 404 link semantics', () => {
  it('renders a single interactive link without a nested button', () => {
    render(React.createElement(NotFound));

    const link = screen.getByRole('link', { name: 'Return to dashboard' });
    expect(link).toHaveAttribute('href', '/dashboard');
    expect(link.querySelector('button')).toBeNull();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('Issue #146: non-modal landing overview', () => {
  it('shows the overview to cold visitors and opens the tour only on demand', () => {
    render(React.createElement(Home));

    expect(screen.getByRole('link', { name: /Open dashboard/i })).toHaveAttribute('href', '/dashboard');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Take product tour' }));
    expect(screen.getByRole('dialog', { name: 'Product tour' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close tour' }));
    expect(hoisted.replace).toHaveBeenCalledWith('/dashboard');
  });

  it('redirects returning visitors who already finished onboarding', () => {
    hoisted.isTourCompleted.mockReturnValue(true);
    render(React.createElement(Home));

    expect(hoisted.replace).toHaveBeenCalledWith('/dashboard');
  });
});
