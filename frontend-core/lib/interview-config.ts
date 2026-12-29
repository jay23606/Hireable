import type {
  CompanyType,
  Difficulty,
  ExperienceLevel,
  RoundFormat,
} from '@/types';

export type { RoundFormat };

export type ResolvedRoundMode =
  | 'viva_only'
  | 'coding_only'
  | 'viva_then_coding'
  | 'uncertain';

export type JdRoundSignal =
  | 'no_coding'
  | 'coding_stated'
  | 'viva_then_coding'
  | 'none';

export interface RoundFormatPlan {
  requestedFormat: RoundFormat;
  resolvedMode: ResolvedRoundMode;
  includeCoding: boolean;
  allowDirectCoding: boolean;
  needsUserChoice: boolean;
  source: 'user_override' | 'job_description' | 'role_inference' | 'default';
  reason: string;
  questionCounts: {
    technical: number;
    project: number;
    hr: number;
  };
}

const NON_ENGINEERING_ROLE_RE =
  /\b(account(?:ant|ing|s)|finance|financial|audit(?:or)?|tax|human\s+resources|hr\b|talent|recruit(?:er|ing)|sales|account\s+executive|business\s+development|marketing|growth|seo|brand|content|copywrit(?:er|ing)|editor|operations|ops\b|supply\s+chain|logistics|procurement|product\s+manager|program\s+manager|project\s+manager|scrum\s+master|business\s+analyst|management\s+consultant|consultant|legal|counsel|paralegal|compliance|customer\s+success|customer\s+support|support\s+specialist|admin(?:istrative)?|executive\s+assistant|teacher|nurse|pharmacist|designer|graphic\s+design|ux\s+researcher)\b/i;

const ENGINEERING_ROLE_RE =
  /\b(software|engineer|developer|programmer|coder|architect|backend|back-end|frontend|front-end|fullstack|full-stack|full\s+stack|web\s+dev|mobile|android|ios|devops|sre|cloud|infra(?:structure)?|platform|systems|embedded|firmware|security|cyber|appsec|data\s+engineer|data\s+scientist|machine\s+learning|ml\b|ai\s+engineer|deep\s+learning|qa\b|sdet|test\s+automation|blockchain|solidity|rust|golang|python|java|node|react|typescript|javascript|database|dba|sql)\b/i;

const NO_CODING_JD_RE =
  /\b(?:no\s+(?:live\s+|technical\s+)?coding|non[- ]coding|viva[- ]only|without\s+coding|no\s+dsa|no\s+leetcode|case\s+study\s+only)\b/i;

const VIVA_JD_RE =
  /\b(?:viva|oral\s+interview|system\s+design|architectur(?:e|al)\s+(?:round|interview|discussion)|technical\s+discussion|phone\s+screen)\b/i;

const CODING_STATED_JD_RE =
  /\b(?:coding\s+(?:round|test|assessment|challenge|interview|only)|direct\s+coding|live\s+coding|pair\s+programming|dsa\s+(?:round|test|interview)|leetcode|hackerrank|coderpad|algorithm(?:ic)?\s+round|take[- ]home\s+coding)\b/i;

export function normalizeRoundFormat(value: unknown): RoundFormat {
  if (typeof value !== 'string') return 'auto';
  const normalized = value.trim().toLowerCase();
  if (
    normalized === 'viva_only' ||
    normalized === 'coding_only' ||
    normalized === 'viva_then_coding' ||
    normalized === 'auto'
  ) {
    return normalized;
  }
  if (normalized === 'no_coding' || normalized === 'round1') return 'viva_only';
  if (normalized === 'round2' || normalized === 'direct_coding') return 'coding_only';
  if (normalized === 'both') return 'viva_then_coding';
  return 'auto';
}

export function isEngineeringRole(targetRole: string): boolean {
  const cleaned = targetRole.trim();
  if (!cleaned) return false;
  if (NON_ENGINEERING_ROLE_RE.test(cleaned)) return false;
  return ENGINEERING_ROLE_RE.test(cleaned);
}

export function detectJdRoundSignal(jobDescription?: string | null): JdRoundSignal {
  const cleaned = (jobDescription ?? '').trim();
  if (!cleaned) return 'none';
  if (NO_CODING_JD_RE.test(cleaned)) return 'no_coding';
  const hasCoding = CODING_STATED_JD_RE.test(cleaned);
  const hasViva = VIVA_JD_RE.test(cleaned);
  if (hasCoding && hasViva) return 'viva_then_coding';
  if (hasCoding) return 'coding_stated';
  return 'none';
}

export function defaultQuestionCountsForDuration(durationMinutes: number): {
  technical: number;
  project: number;
  hr: number;
} {
  if (durationMinutes >= 20) {
    return { technical: 6, project: 2, hr: 1 };
  }
  return { technical: 4, project: 1, hr: 1 };
}

export function resolveRoundFormatPlan(input: {
  targetRole: string;
  roundFormat?: RoundFormat | string | null;
  jobDescription?: string | null;
  durationMinutes?: number;
}): RoundFormatPlan {
  const requestedFormat = normalizeRoundFormat(input.roundFormat);
  const questionCounts = defaultQuestionCountsForDuration(input.durationMinutes ?? 15);
  const jdSignal = detectJdRoundSignal(input.jobDescription);
  const isEng = isEngineeringRole(input.targetRole);

  if (requestedFormat === 'viva_only') {
    return {
      requestedFormat,
      resolvedMode: 'viva_only',
      includeCoding: false,
      allowDirectCoding: false,
      needsUserChoice: false,
      source: 'user_override',
      reason: 'Viva only selected: no coding IDE round will be required or pushed.',
      questionCounts,
    };
  }

  if (requestedFormat === 'coding_only') {
    return {
      requestedFormat,
      resolvedMode: 'coding_only',
      includeCoding: true,
      allowDirectCoding: true,
      needsUserChoice: false,
      source: 'user_override',
      reason: 'Direct Coding IDE selected: you can start coding immediately without completing a viva first.',
      questionCounts,
    };
  }

  if (requestedFormat === 'viva_then_coding') {
    return {
      requestedFormat,
      resolvedMode: 'viva_then_coding',
      includeCoding: true,
      allowDirectCoding: true,
      needsUserChoice: false,
      source: 'user_override',
      reason: 'Viva + Coding IDE selected: practice an oral interview followed by live coding.',
      questionCounts,
    };
  }

  if (jdSignal === 'no_coding') {
    return {
      requestedFormat,
      resolvedMode: 'viva_only',
      includeCoding: false,
      allowDirectCoding: false,
      needsUserChoice: false,
      source: 'job_description',
      reason: 'Job description indicates no coding round. Defaulting to Viva only (you can override anytime).',
      questionCounts,
    };
  }

  if (jdSignal === 'coding_stated') {
    return {
      requestedFormat,
      resolvedMode: 'coding_only',
      includeCoding: true,
      allowDirectCoding: true,
      needsUserChoice: false,
      source: 'job_description',
      reason: 'Job description states a coding round. Direct Coding IDE access is enabled.',
      questionCounts,
    };
  }

  if (jdSignal === 'viva_then_coding') {
    return {
      requestedFormat,
      resolvedMode: 'viva_then_coding',
      includeCoding: true,
      allowDirectCoding: true,
      needsUserChoice: false,
      source: 'job_description',
      reason: 'Job description mentions both discussion/design and coding rounds.',
      questionCounts,
    };
  }

  if (!isEng && input.targetRole.trim().length > 0) {
    return {
      requestedFormat,
      resolvedMode: 'viva_only',
      includeCoding: false,
      allowDirectCoding: false,
      needsUserChoice: false,
      source: 'role_inference',
      reason: 'Role appears non-coding; defaulting to a role-specific viva with no coding IDE round. Override below if coding is expected.',
      questionCounts,
    };
  }

  return {
    requestedFormat,
    resolvedMode: 'uncertain',
    includeCoding: false,
    allowDirectCoding: false,
    needsUserChoice: true,
    source: 'default',
    reason: 'No round format was stated in a job description. We do not assume a two-round company process—choose Viva only, Coding IDE only, or Viva + Coding IDE below.',
    questionCounts,
  };
}

export function shouldAllowDirectCoding(input: {
  directParam?: string | boolean | null;
  roundFormat?: string | null;
  jobDescription?: string | null;
}): boolean {
  if (input.directParam === true) return true;
  if (typeof input.directParam === 'string') {
    const normalized = input.directParam.trim().toLowerCase();
    if (normalized === '1' || normalized === 'true' || normalized === 'yes') {
      return true;
    }
  }
  const normalizedFormat = normalizeRoundFormat(input.roundFormat);
  if (normalizedFormat === 'coding_only') return true;
  const signal = detectJdRoundSignal(input.jobDescription);
  return signal === 'coding_stated' || signal === 'viva_then_coding';
}

export function shouldShowCodingFollowUp(input: {
  targetRole: string;
  config?: Record<string, unknown> | null;
}): {
  mode: ResolvedRoundMode;
  showCodingPrompt: boolean;
  showCodeSnapshot: boolean;
  isVivaOnly: boolean;
  isCodingOnly: boolean;
} {
  const cfg = input.config ?? {};
  const explicitFormat =
    cfg.roundFormat ?? cfg.round_format ?? cfg.roundMode ?? cfg.round_mode;
  const explicitIncludeCoding =
    typeof cfg.includeCoding === 'boolean'
      ? cfg.includeCoding
      : typeof cfg.include_coding === 'boolean'
      ? cfg.include_coding
      : undefined;
  const jobDescription =
    typeof cfg.jobDescription === 'string'
      ? cfg.jobDescription
      : typeof cfg.job_description === 'string'
      ? cfg.job_description
      : undefined;

  if (cfg.type === 'coding' || explicitFormat === 'coding_only') {
    return {
      mode: 'coding_only',
      showCodingPrompt: false,
      showCodeSnapshot: true,
      isVivaOnly: false,
      isCodingOnly: true,
    };
  }

  if (explicitIncludeCoding === false || explicitFormat === 'viva_only') {
    return {
      mode: 'viva_only',
      showCodingPrompt: false,
      showCodeSnapshot: false,
      isVivaOnly: true,
      isCodingOnly: false,
    };
  }

  if (explicitFormat === 'viva_then_coding' || explicitIncludeCoding === true) {
    return {
      mode: 'viva_then_coding',
      showCodingPrompt: true,
      showCodeSnapshot: true,
      isVivaOnly: false,
      isCodingOnly: false,
    };
  }

  const plan = resolveRoundFormatPlan({
    targetRole: input.targetRole,
    roundFormat: typeof explicitFormat === 'string' ? explicitFormat : 'auto',
    jobDescription,
  });

  if (plan.resolvedMode === 'viva_only') {
    return {
      mode: 'viva_only',
      showCodingPrompt: false,
      showCodeSnapshot: false,
      isVivaOnly: true,
      isCodingOnly: false,
    };
  }

  if (plan.resolvedMode === 'viva_then_coding') {
    return {
      mode: 'viva_then_coding',
      showCodingPrompt: true,
      showCodeSnapshot: true,
      isVivaOnly: false,
      isCodingOnly: false,
    };
  }

  return {
    mode: 'uncertain',
    showCodingPrompt: false,
    showCodeSnapshot: false,
    isVivaOnly: false,
    isCodingOnly: false,
  };
}

export interface InterviewSetupDraft {
  targetRole?: string;
  targetCompany?: string;
  companyType?: CompanyType;
  experienceLevel?: ExperienceLevel;
  difficulty?: Difficulty;
  durationMinutes?: 15 | 20;
  customInstructions?: string;
  jobDescription?: string;
  jobId?: string;
  topics?: string[];
  mode?: 'voice' | 'text';
  provider?: 'cloud_api' | 'ollama_local';
  roundFormat?: RoundFormat;
  sourceQueryKey?: string;
}

export const INTERVIEW_SETUP_DRAFT_KEY = 'interview-setup-draft';

const DIFFICULTY_VALUES: readonly Difficulty[] = ['easy', 'medium', 'hard', 'adaptive'];
const EXPERIENCE_LEVEL_VALUES: readonly ExperienceLevel[] = [
  'internship',
  'entry_level',
  'one_to_three',
  'three_plus',
];
const COMPANY_TYPE_VALUES: readonly CompanyType[] = [
  'product_based',
  'startup',
  'service_based',
  'other',
];

function readEnum<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === 'string' && allowed.includes(value as T) ? (value as T) : undefined;
}

function readTrimmed(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().slice(0, maxLength);
  return trimmed || undefined;
}

function readDuration(value: unknown): 15 | 20 | undefined {
  if (value === 20 || value === '20') return 20;
  if (value === 15 || value === '15') return 15;
  return undefined;
}

function readTopicsList(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    const cleaned = Array.from(
      new Set(
        value
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim().slice(0, 80))
          .filter(Boolean),
      ),
    ).slice(0, 8);
    return cleaned.length > 0 ? cleaned : undefined;
  }
  if (typeof value === 'string') {
    const cleaned = Array.from(
      new Set(
        value
          .split(',')
          .map((item) => item.trim().slice(0, 80))
          .filter(Boolean),
      ),
    ).slice(0, 8);
    return cleaned.length > 0 ? cleaned : undefined;
  }
  return undefined;
}

export function extractInterviewSetupDraft(input: {
  targetRole?: string | null;
  jobId?: string | null;
  config?: Record<string, unknown> | null;
}): InterviewSetupDraft {
  const cfg = input.config ?? {};
  const draft: InterviewSetupDraft = {};
  const targetRole = readTrimmed(input.targetRole ?? cfg.targetRole ?? cfg.target_role, 120);
  const targetCompany = readTrimmed(cfg.targetCompany ?? cfg.target_company, 120);
  const companyType = readEnum(cfg.companyType ?? cfg.company_type, COMPANY_TYPE_VALUES);
  const experienceLevel = readEnum(
    cfg.experienceLevel ?? cfg.experience_level,
    EXPERIENCE_LEVEL_VALUES,
  );
  const difficulty = readEnum(cfg.difficulty, DIFFICULTY_VALUES);
  const durationMinutes = readDuration(cfg.durationMinutes ?? cfg.duration_minutes);
  const customInstructions = readTrimmed(cfg.customInstructions ?? cfg.custom_instructions, 500);
  const jobDescription = readTrimmed(cfg.jobDescription ?? cfg.job_description, 1500);
  const jobId = readTrimmed(input.jobId ?? cfg.jobId ?? cfg.job_id, 200);
  const topics = readTopicsList(cfg.topics ?? cfg.focusAreas ?? cfg.focus_areas);
  const mode = readEnum(cfg.mode, ['voice', 'text'] as const);
  const provider = readEnum(cfg.provider, ['cloud_api', 'ollama_local'] as const);
  const rawRound = cfg.roundFormat ?? cfg.round_format ?? cfg.roundMode ?? cfg.round_mode;
  const roundFormat = typeof rawRound === 'string' ? normalizeRoundFormat(rawRound) : undefined;

  if (targetRole) draft.targetRole = targetRole;
  if (targetCompany) draft.targetCompany = targetCompany;
  if (companyType) draft.companyType = companyType;
  if (experienceLevel) draft.experienceLevel = experienceLevel;
  if (difficulty) draft.difficulty = difficulty;
  if (durationMinutes) draft.durationMinutes = durationMinutes;
  if (customInstructions) draft.customInstructions = customInstructions;
  if (jobDescription) draft.jobDescription = jobDescription;
  if (jobId) draft.jobId = jobId;
  if (topics) draft.topics = topics;
  if (mode) draft.mode = mode;
  if (provider) draft.provider = provider;
  if (roundFormat) draft.roundFormat = roundFormat;
  return draft;
}

export function buildInterviewSetupHref(draft: InterviewSetupDraft): string {
  const params = new URLSearchParams();
  const targetRole = readTrimmed(draft.targetRole, 120);
  const targetCompany = readTrimmed(draft.targetCompany, 120);
  const customInstructions = readTrimmed(draft.customInstructions, 500);
  const jobDescription = readTrimmed(draft.jobDescription, 1500);
  const jobId = readTrimmed(draft.jobId, 200);
  const topics = readTopicsList(draft.topics);

  if (targetRole) params.set('role', targetRole);
  if (targetCompany) params.set('company', targetCompany);
  if (draft.companyType) params.set('companyType', draft.companyType);
  if (draft.experienceLevel) params.set('experienceLevel', draft.experienceLevel);
  if (draft.difficulty) params.set('difficulty', draft.difficulty);
  if (draft.durationMinutes === 15 || draft.durationMinutes === 20) {
    params.set('duration', String(draft.durationMinutes));
  }
  if (customInstructions) params.set('customInstructions', customInstructions);
  if (jobDescription) params.set('jd', jobDescription);
  if (jobId) params.set('jobId', jobId);
  if (topics && topics.length > 0) params.set('skills', topics.join(','));
  if (draft.mode) params.set('mode', draft.mode);
  if (draft.provider) params.set('provider', draft.provider);
  if (draft.roundFormat && draft.roundFormat !== 'auto') {
    params.set('round', draft.roundFormat);
  }

  const query = params.toString();
  return query ? `/dashboard/interview?${query}` : '/dashboard/interview';
}

export function resolveInitialInterviewSetup(input: {
  queryKey: string;
  queryDraft: InterviewSetupDraft;
  storedDraft?: InterviewSetupDraft | null;
  lastSessionDraft?: InterviewSetupDraft | null;
  profileDefaults?: { targetRole?: string; skills?: string[] };
}): InterviewSetupDraft {
  const hasQueryParams = input.queryKey.trim().length > 0;
  const storedMatchesQuery =
    Boolean(input.storedDraft) &&
    input.storedDraft?.sourceQueryKey === input.queryKey;

  if (storedMatchesQuery && input.storedDraft) {
    return {
      ...input.queryDraft,
      ...input.storedDraft,
      topics: input.storedDraft.topics ?? input.queryDraft.topics ?? input.profileDefaults?.skills?.slice(0, 6),
    };
  }

  if (hasQueryParams) {
    return {
      ...input.queryDraft,
      targetRole: input.queryDraft.targetRole || input.profileDefaults?.targetRole || '',
      topics: input.queryDraft.topics ?? input.profileDefaults?.skills?.slice(0, 6),
    };
  }

  const fallback = input.storedDraft ?? input.lastSessionDraft ?? {};
  return {
    ...fallback,
    targetRole: fallback.targetRole || input.profileDefaults?.targetRole || '',
    topics: fallback.topics ?? input.profileDefaults?.skills?.slice(0, 6),
  };
}

export function resolveJobMetadataWithOverrides(input: {
  requestedTitle: string;
  requestedCompany?: string;
  discoveredJob?: { title?: string | null; company?: string | null } | null;
}): {
  title: string;
  company: string;
  companySource: 'user_override' | 'discovered_job' | 'default';
} {
  const requestedTitle = readTrimmed(input.requestedTitle, 120);
  const requestedCompany = readTrimmed(input.requestedCompany, 120);
  const jobTitle = readTrimmed(input.discoveredJob?.title, 120);
  const jobCompany = readTrimmed(input.discoveredJob?.company, 120);

  return {
    title: requestedTitle || jobTitle || 'Target Role',
    company: requestedCompany || jobCompany || 'Target Company',
    companySource: requestedCompany
      ? 'user_override'
      : jobCompany
      ? 'discovered_job'
      : 'default',
  };
}

export function resolveInterviewFocusTopics(
  targetRole: string,
  topics: readonly string[],
): string[] {
  const normalizedTopics = topics
    .map((topic) => topic.trim())
    .filter((topic) => topic.length > 0);

  return normalizedTopics.length > 0
    ? normalizedTopics
    : [`General ${targetRole.trim()} Concepts`];
}
