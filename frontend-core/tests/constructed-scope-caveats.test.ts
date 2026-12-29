import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { generateSchedules, replaySchedule } from '../lib/constructed/engine';
import { createSeatAttempt } from '../lib/constructed/fixtures';
import {
  QUESTION_BANK,
  getQuestionById,
} from '../lib/constructed/question-bank';
import RepairExperiment from '../components/constructed/RepairExperiment';

afterEach(() => {
  cleanup();
});

describe('constructed scope caveats, alternatives, and failed-commit simulation (H-115 / #121)', () => {
  it('models failed commits (rollbacks) separately from zero returned rows', () => {
    const { scenario, schedule } = createSeatAttempt();

    // Under conditional-confirm-success, first write matches 1 row but rolls back -> rejected, inventory preserved for second write.
    const safeRollback = replaySchedule(
      scenario,
      schedule,
      4,
      'conditional-confirm-success',
      { failCommitOnFirstWrite: true },
    );
    expect(safeRollback.transitions[2].writeResult).toEqual({
      returnedRows: 1,
      committed: false,
      commitFailed: true,
    });
    expect(safeRollback.transitions[2].after.remaining).toBe(1);
    expect(safeRollback.transitions[2].outcome).toBe('rejected');
    expect(safeRollback.transitions[3].writeResult).toEqual({
      returnedRows: 1,
      committed: true,
    });
    expect(safeRollback.transitions[3].outcome).toBe('confirmed');
    expect(safeRollback.state.remaining).toBe(0);
    expect(safeRollback.state.confirmations).toHaveLength(1);
    expect(safeRollback.warning).toBeNull();

    // Under conditional-ignore-result, rollback still emits a phantom confirmation -> capacity-mismatch warning.
    const unsafeRollback = replaySchedule(
      scenario,
      schedule,
      4,
      'conditional-ignore-result',
      { failCommitOnFirstWrite: true },
    );
    expect(unsafeRollback.transitions[2].outcome).toBe('confirmed');
    expect(unsafeRollback.transitions[3].outcome).toBe('confirmed');
    expect(unsafeRollback.state.confirmations).toHaveLength(2);
    expect(unsafeRollback.warning?.code).toBe('capacity-mismatch');

    // Actor-specific rollback works deterministically across schedules.
    const actorB = replaySchedule(
      scenario,
      generateSchedules(scenario)[5], // Br Bw Ar Aw
      4,
      'conditional-confirm-success',
      { failCommitOnActor: 'B' },
    );
    expect(actorB.transitions[1].writeResult?.commitFailed).toBe(true);
    expect(actorB.transitions[1].outcome).toBe('rejected');
    expect(actorB.transitions[3].outcome).toBe('confirmed');
  });

  it('attaches scoped caveats, domain warnings, isolation notes, and valid alternatives across all 50 scenarios', () => {
    expect(QUESTION_BANK).toHaveLength(50);

    for (const question of QUESTION_BANK) {
      expect(question.caveats.modelScope.length).toBeGreaterThan(20);
      expect(question.caveats.productionCaveat.length).toBeGreaterThan(20);
      const joinedAlternatives = question.caveats.validAlternatives.join(' ');
      expect(joinedAlternatives).toContain('SELECT ... FOR UPDATE');
      expect(joinedAlternatives).toContain('SERIALIZABLE');
      expect(joinedAlternatives).toContain('UNIQUE constraint');
    }

    // External side-effect scenarios include outbox + idempotency caveat.
    for (const id of [
      'airline-window-seat',
      'flash-sale-phone',
      'gift-card-credit',
      'referral-bonus-payout',
      'instant-refund-voucher',
      'corporate-expense-cap',
      'sms-otp-quota',
      'webhook-delivery-claim',
      'password-reset-quota',
    ]) {
      const q = getQuestionById(id);
      expect(q?.caveats.productionCaveat).toMatch(/transactional outbox/i);
      expect(q?.caveats.productionCaveat).toMatch(/idempotency/i);
    }

    // Lock/lease scenarios include TTL, owner, fencing, and reclaim caveats.
    for (const id of [
      'cart-hold-token',
      'primary-lease-flag',
      'distributed-cron-lock',
      'cache-stampede-slot',
      'warm-worker-claim',
      'shard-rebalance-lock',
      'leader-epoch-token',
      'dlq-job-retry',
      'sandbox-container-slot',
    ]) {
      const q = getQuestionById(id);
      expect(q?.caveats.productionCaveat).toMatch(/TTL/i);
      expect(q?.caveats.productionCaveat).toMatch(/fencing/i);
      expect(q?.caveats.productionCaveat).toMatch(/owner/i);
      expect(q?.caveats.productionCaveat).toMatch(/reclaim/i);
    }

    // Rate-limit / quota scenarios mention window reset / refill.
    for (const id of ['sms-otp-quota', 'api-burst-token', 'password-reset-quota']) {
      expect(getQuestionById(id)?.caveats.productionCaveat).toMatch(/window reset\/refill/i);
    }

    // Isolation distinctions explicitly reference READ COMMITTED.
    for (const id of [
      'last-seat',
      'sleeper-berth',
      'event-merch-hoodie',
      'trial-extension-credit',
      'unique-promo-slot-row',
      'leader-epoch-token',
      'invite-workspace-seat',
    ]) {
      expect(getQuestionById(id)?.caveats.isolationNote).toMatch(/READ COMMITTED/i);
    }
  });

  it('acknowledges CHECK (>= 0) truth in #10, aligns #42 with 02A reserve-commit-release, and scopes #21/#46', () => {
    const gpu = getQuestionById('warehouse-gpu-unit');
    expect(gpu?.repairChoices[2].explanation).toMatch(/CHECK \(available >= 0\) keeps stock non-negative/i);
    expect(gpu?.caveats.validAlternatives.some((alt) => alt.includes('CHECK (available >= 0)'))).toBe(true);

    const credit = getQuestionById('free-ai-interview-credit');
    expect(credit?.repairChoices[2].label).toMatch(/reserve credit/i);
    expect(credit?.repairChoices[2].label).toMatch(/release on failed start/i);
    expect(credit?.repairChoices[2].explanation).toMatch(/02A reserve-commit-release/i);
    expect(credit?.caveats.productionCaveat).toMatch(/release on failed start/i);

    expect(getQuestionById('corporate-expense-cap')?.caveats.modelScope).toMatch(/duplicate receipt/i);
    expect(getQuestionById('mentor-office-hour')?.caveats.modelScope).toMatch(/time-range overlap/i);
  });

  it('renders caveats, valid alternatives, and failed-commit rollback trace in RepairExperiment', () => {
    const creditQuestion = getQuestionById('free-ai-interview-credit');
    expect(creditQuestion).toBeDefined();

    render(
      React.createElement(RepairExperiment, {
        scheduleIndex: 1, // Ar Br Aw Bw
        onSelectSchedule: () => undefined,
        question: creditQuestion,
      }),
    );

    fireEvent.click(screen.getByRole('radio', { name: creditQuestion!.repairChoices[2].label }));
    fireEvent.click(screen.getByRole('button', { name: 'Test chosen fix' }));

    const caveatsPanel = screen.getByLabelText('Scope caveats and valid alternatives');
    expect(caveatsPanel).toBeVisible();
    const altList = within(caveatsPanel).getByRole('list');
    expect(within(altList).getByText(/SELECT \.\.\. FOR UPDATE/)).toBeVisible();
    expect(within(altList).getByText(/SERIALIZABLE/)).toBeVisible();
    expect(within(altList).getByText(/UNIQUE constraint/)).toBeVisible();

    fireEvent.click(screen.getByLabelText('Simulate failed commit (rollback) on first matching write'));
    fireEvent.click(screen.getByRole('button', { name: 'Open exact trace for this order' }));
    expect(screen.getByText(/no \(commit failed \/ rolled back\)/i)).toBeVisible();
  });
});
