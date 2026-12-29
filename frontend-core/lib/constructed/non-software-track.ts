export type DeduplicationRuleId =
  | 'delay-or-note'
  | 'amount-and-date'
  | 'unique-reference';

export type PayoutDecision = 'approve' | 'hold';

export type SubmissionKind = 'duplicate' | 'decoy';

export interface ReferenceRecord {
  readonly referenceId: string;
  readonly secondaryId?: string;
  readonly person: string;
  readonly amountLabel: string;
  readonly dateLabel: string;
  readonly description: string;
  readonly note: string;
}

export interface SubmissionCase {
  readonly id: string;
  readonly kind: SubmissionKind;
  readonly label: string;
  readonly record: ReferenceRecord;
  readonly expectedDecision: PayoutDecision;
  readonly whyExpected: string;
}

export interface DeduplicationRule {
  readonly id: DeduplicationRuleId;
  readonly label: string;
  readonly description: string;
  readonly duplicateDecision: PayoutDecision;
  readonly decoyDecision: PayoutDecision;
  readonly duplicateOutcome: string;
  readonly decoyOutcome: string;
  readonly tradeoffSummary: string;
}

export interface NonSoftwareScenario {
  readonly id: 'duplicate-reimbursement' | 'duplicate-refund';
  readonly title: string;
  readonly domainLabel: string;
  readonly roleLabel: string;
  readonly prompt: string;
  readonly existingLabel: string;
  readonly existingRecord: ReferenceRecord;
  readonly duplicateCase: SubmissionCase;
  readonly decoyCase: SubmissionCase;
  readonly rules: readonly [DeduplicationRule, DeduplicationRule, DeduplicationRule];
  readonly bestRuleId: DeduplicationRuleId;
}

export interface RuleCaseResult {
  readonly caseId: string;
  readonly kind: SubmissionKind;
  readonly decision: PayoutDecision;
  readonly expectedDecision: PayoutDecision;
  readonly matchesExpected: boolean;
  readonly outcomeText: string;
  readonly errorKind: 'none' | 'double-payout' | 'false-positive';
}

export interface RuleEvaluation {
  readonly rule: DeduplicationRule;
  readonly duplicate: RuleCaseResult;
  readonly decoy: RuleCaseResult;
  readonly protectsBoth: boolean;
}

export interface StructuredDeduplicationChoice {
  readonly duplicateDecision: PayoutDecision | '';
  readonly decoyDecision: PayoutDecision | '';
  readonly ruleId: DeduplicationRuleId | '';
}

export interface ObservedTransferResult {
  readonly status: 'not-attempted' | 'completed';
  readonly duplicateDecisionCorrect: boolean | null;
  readonly decoyDecisionCorrect: boolean | null;
  readonly ruleChoiceCorrect: boolean | null;
  readonly correctCount: number | null;
  readonly totalChecks: 3;
  readonly source: 'deterministic-structured-choices';
}

export interface SelfRatingState {
  readonly status: 'unrated' | 'rated';
  readonly value: 0 | 1 | 2 | 3 | 4 | null;
  readonly source: 'learner-self-report';
}

export type FreeTextStatus = 'empty' | 'unreviewed';

export interface NonSoftwareAssessmentRecord {
  readonly scenarioId: NonSoftwareScenario['id'];
  readonly observed_transfer: ObservedTransferResult;
  readonly self_rating: SelfRatingState;
  readonly free_text_status: FreeTextStatus;
}

export const NON_SOFTWARE_REIMBURSEMENT_SCENARIO: NonSoftwareScenario = {
  id: 'duplicate-reimbursement',
  title: 'Duplicate reimbursement vs legitimate second cab',
  domainLabel: 'Accounts & Expense Desk',
  roleLabel: 'Accounts Payable',
  prompt:
    'One cab receipt was already paid earlier today. Two new expense claims arrive for the same person and the same amount. Decide which one should be held back and which one should be paid.',
  existingLabel: 'Already paid earlier today',
  existingRecord: {
    referenceId: 'RCP-408',
    person: 'Meera Patel',
    amountLabel: '₹1,200',
    dateLabel: '12 Oct',
    description: 'Airport to client office cab',
    note: 'Morning client visit',
  },
  duplicateCase: {
    id: 'reimbursement-duplicate',
    kind: 'duplicate',
    label: 'Claim 1',
    record: {
      referenceId: 'RCP-408',
      person: 'Meera Patel',
      amountLabel: '₹1,200',
      dateLabel: '12 Oct',
      description: 'Airport to client office cab',
      note: 'Resent after upload page timed out',
    },
    expectedDecision: 'hold',
    whyExpected:
      'Receipt RCP-408 was already paid once. Even though the note changed after a timeout, paying it again creates a double reimbursement.',
  },
  decoyCase: {
    id: 'reimbursement-decoy',
    kind: 'decoy',
    label: 'Claim 2',
    record: {
      referenceId: 'RCP-409',
      person: 'Meera Patel',
      amountLabel: '₹1,200',
      dateLabel: '12 Oct',
      description: 'Client office to airport return cab',
      note: 'Return trip on the same day',
    },
    expectedDecision: 'approve',
    whyExpected:
      'Same person, same date, and same ₹1,200 fare — but a different receipt reference (RCP-409). Holding this back wrongly delays a valid return trip claim.',
  },
  rules: [
    {
      id: 'delay-or-note',
      label: 'Approve if the note differs or arrives later',
      description:
        'Only stops identical wording sent at the exact same minute; allows retries with a new message.',
      duplicateDecision: 'approve',
      decoyDecision: 'approve',
      duplicateOutcome: 'Pays receipt RCP-408 a second time (₹2,400 paid for one ride).',
      decoyOutcome: 'Pays valid return receipt RCP-409.',
      tradeoffSummary: 'Avoids false holds, but lets a retried duplicate get paid twice.',
    },
    {
      id: 'amount-and-date',
      label: 'Hold if same person, same amount, and same date',
      description:
        'Flags any second claim from the same employee on the same day with the same fare.',
      duplicateDecision: 'hold',
      decoyDecision: 'hold',
      duplicateOutcome: 'Stops duplicate receipt RCP-408 from being paid twice.',
      decoyOutcome: 'Wrongly blocks valid return receipt RCP-409 because the fare and date match.',
      tradeoffSummary: 'Stops duplicates, but causes a false positive on equal-amount legitimate claims.',
    },
    {
      id: 'unique-reference',
      label: 'Allow one payout per unique receipt reference',
      description:
        'Checks whether the receipt reference number has already been paid; holds repeats and approves new receipts.',
      duplicateDecision: 'hold',
      decoyDecision: 'approve',
      duplicateOutcome: 'Stops duplicate receipt RCP-408 because that exact receipt was already paid.',
      decoyOutcome: 'Pays valid return receipt RCP-409 because it has a distinct receipt reference.',
      tradeoffSummary: 'Stops the duplicate without wrongly holding back a legitimate equal-amount claim.',
    },
  ],
  bestRuleId: 'unique-reference',
};

export const NON_SOFTWARE_REFUND_TRANSFER_SCENARIO: NonSoftwareScenario = {
  id: 'duplicate-refund',
  title: 'Duplicate customer refund vs second equal-amount return',
  domainLabel: 'Commerce & Support Operations',
  roleLabel: 'Refunds Desk',
  prompt:
    'A refund for one returned shirt was already sent earlier today. Two new refund requests arrive for the same customer and the same amount. Decide which to hold and which to approve.',
  existingLabel: 'Already refunded earlier today',
  existingRecord: {
    referenceId: 'RET-201',
    secondaryId: 'ORD-912',
    person: 'Rohan Verma',
    amountLabel: '₹850',
    dateLabel: '14 Oct',
    description: 'Cotton shirt (Size M)',
    note: 'Size exchange return completed',
  },
  duplicateCase: {
    id: 'refund-duplicate',
    kind: 'duplicate',
    label: 'Request 1',
    record: {
      referenceId: 'RET-201',
      secondaryId: 'ORD-912',
      person: 'Rohan Verma',
      amountLabel: '₹850',
      dateLabel: '14 Oct',
      description: 'Cotton shirt (Size M)',
      note: 'Customer clicked Submit again after slow page',
    },
    expectedDecision: 'hold',
    whyExpected:
      'Return RET-201 for order ORD-912 was already refunded. A second click or updated message must not issue a second refund.',
  },
  decoyCase: {
    id: 'refund-decoy',
    kind: 'decoy',
    label: 'Request 2',
    record: {
      referenceId: 'RET-202',
      secondaryId: 'ORD-913',
      person: 'Rohan Verma',
      amountLabel: '₹850',
      dateLabel: '14 Oct',
      description: 'Cotton shirt (Size L)',
      note: 'Returned from a separate order placed the same week',
    },
    expectedDecision: 'approve',
    whyExpected:
      'Same customer, same date, and same ₹850 price — but a separate order and return reference (ORD-913 / RET-202). Blocking it denies a rightful refund.',
  },
  rules: [
    {
      id: 'delay-or-note',
      label: 'Approve if the note differs or arrives later',
      description:
        'Allows any refund request sent a few minutes later or with a new explanation note.',
      duplicateDecision: 'approve',
      decoyDecision: 'approve',
      duplicateOutcome: 'Refunds return RET-201 a second time (₹1,700 returned for one shirt).',
      decoyOutcome: 'Approves valid return RET-202.',
      tradeoffSummary: 'Lets legitimate refunds through, but pays a duplicate refund on retries.',
    },
    {
      id: 'amount-and-date',
      label: 'Hold if same customer, same amount, and same date',
      description:
        'Stops any second refund request for the same customer when the rupee amount and day match.',
      duplicateDecision: 'hold',
      decoyDecision: 'hold',
      duplicateOutcome: 'Stops duplicate return RET-201 from being refunded twice.',
      decoyOutcome: 'Wrongly blocks valid return RET-202 from a separate order with the same price.',
      tradeoffSummary: 'Prevents duplicates, but wrongly blocks legitimate equal-amount refunds.',
    },
    {
      id: 'unique-reference',
      label: 'Allow one refund per unique return reference',
      description:
        'Matches the unique return/order reference number; holds repeats and approves distinct returns.',
      duplicateDecision: 'hold',
      decoyDecision: 'approve',
      duplicateOutcome: 'Stops duplicate return RET-201 because that return was already refunded.',
      decoyOutcome: 'Approves valid return RET-202 because its order and return reference are distinct.',
      tradeoffSummary: 'Prevents double refunds while honoring a second equal-amount return.',
    },
  ],
  bestRuleId: 'unique-reference',
};

export const NON_SOFTWARE_SCENARIOS: readonly [NonSoftwareScenario, NonSoftwareScenario] = [
  NON_SOFTWARE_REIMBURSEMENT_SCENARIO,
  NON_SOFTWARE_REFUND_TRANSFER_SCENARIO,
];

export function evaluateRule(
  scenario: NonSoftwareScenario,
  ruleId: DeduplicationRuleId,
): RuleEvaluation {
  const rule = scenario.rules.find((entry) => entry.id === ruleId) ?? scenario.rules[0];

  const dupMatches = rule.duplicateDecision === scenario.duplicateCase.expectedDecision;
  const decoyMatches = rule.decoyDecision === scenario.decoyCase.expectedDecision;

  return {
    rule,
    duplicate: {
      caseId: scenario.duplicateCase.id,
      kind: 'duplicate',
      decision: rule.duplicateDecision,
      expectedDecision: scenario.duplicateCase.expectedDecision,
      matchesExpected: dupMatches,
      outcomeText: rule.duplicateOutcome,
      errorKind: dupMatches ? 'none' : 'double-payout',
    },
    decoy: {
      caseId: scenario.decoyCase.id,
      kind: 'decoy',
      decision: rule.decoyDecision,
      expectedDecision: scenario.decoyCase.expectedDecision,
      matchesExpected: decoyMatches,
      outcomeText: rule.decoyOutcome,
      errorKind: decoyMatches ? 'none' : 'false-positive',
    },
    protectsBoth: dupMatches && decoyMatches,
  };
}

export function evaluateObservedTransfer(
  scenario: NonSoftwareScenario,
  choice: StructuredDeduplicationChoice,
): ObservedTransferResult {
  if (!choice.duplicateDecision || !choice.decoyDecision || !choice.ruleId) {
    return {
      status: 'not-attempted',
      duplicateDecisionCorrect: null,
      decoyDecisionCorrect: null,
      ruleChoiceCorrect: null,
      correctCount: null,
      totalChecks: 3,
      source: 'deterministic-structured-choices',
    };
  }

  const duplicateDecisionCorrect = choice.duplicateDecision === scenario.duplicateCase.expectedDecision;
  const decoyDecisionCorrect = choice.decoyDecision === scenario.decoyCase.expectedDecision;
  const ruleChoiceCorrect = choice.ruleId === scenario.bestRuleId;
  const correctCount = [duplicateDecisionCorrect, decoyDecisionCorrect, ruleChoiceCorrect]
    .filter(Boolean)
    .length;

  return {
    status: 'completed',
    duplicateDecisionCorrect,
    decoyDecisionCorrect,
    ruleChoiceCorrect,
    correctCount,
    totalChecks: 3,
    source: 'deterministic-structured-choices',
  };
}

export function createUnratedSelfRating(): SelfRatingState {
  return {
    status: 'unrated',
    value: null,
    source: 'learner-self-report',
  };
}

export function createNonSoftwareAssessment(
  scenario: NonSoftwareScenario,
  choice: StructuredDeduplicationChoice,
  freeTextExplanation: string,
  selfRatingValue: 0 | 1 | 2 | 3 | 4 | null,
): NonSoftwareAssessmentRecord {
  const trimmed = freeTextExplanation.trim();
  return {
    scenarioId: scenario.id,
    observed_transfer: evaluateObservedTransfer(scenario, choice),
    self_rating: {
      status: selfRatingValue === null ? 'unrated' : 'rated',
      value: selfRatingValue,
      source: 'learner-self-report',
    },
    free_text_status: trimmed.length > 0 ? 'unreviewed' : 'empty',
  };
}
