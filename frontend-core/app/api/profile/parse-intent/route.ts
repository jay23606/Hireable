import { NextResponse } from 'next/server';
import { normalizeGithubUsername } from '@/lib/onboarding';
import {
  extractJdFacts,
  verifySourcePhrase,
  type ExtractedFact,
  type JdExtractionResult,
} from '@/lib/jd-extraction';

export const runtime = 'nodejs';

export interface ExtractedIntent {
  targetRole?: string;
  github?: string;
  leetcodeUrl?: string;
  linkedinText?: string;
  linkedinUrl?: string;
  project?: {
    title: string;
    repoUrl?: string;
    liveUrl?: string;
    description: string;
  };
  displayName?: string;
}

export interface ParseIntentResponse {
  extracted: ExtractedIntent;
  jdFacts: JdExtractionResult;
  reply: string;
}

function extractWithHeuristics(
  message: string,
  current: Record<string, unknown> = {}
): ParseIntentResponse {
  const text = message.trim();
  const extracted: ExtractedIntent = {};

  // 1. GitHub Extraction
  const ghUrlMatch = text.match(/https?:\/\/(?:www\.)?github\.com\/([a-zA-Z0-9_-]+)(?:\/([a-zA-Z0-9_.-]+))?/i);
  const ghExplicitMatch = text.match(/(?:github|gh)[:\s]+@?([a-zA-Z0-9_-]+)/i);

  if (ghUrlMatch && !ghUrlMatch[2]) {
    extracted.github = normalizeGithubUsername(ghUrlMatch[1]);
  } else if (ghExplicitMatch) {
    extracted.github = normalizeGithubUsername(ghExplicitMatch[1]);
  }

  // 2. LeetCode / Coding Profile
  const lcMatch = text.match(
    /(https?:\/\/(?:www\.)?(?:leetcode\.com\/[^\s]+|hackerrank\.com\/[^\s]+|codeforces\.com\/[^\s]+|codechef\.com\/[^\s]+))/i
  );
  if (lcMatch) {
    extracted.leetcodeUrl = lcMatch[1];
  }

  // 3. LinkedIn URL or LinkedIn text
  const liMatch = text.match(/(https?:\/\/(?:www\.)?linkedin\.com\/in\/[^\s]+)/i);
  if (liMatch) {
    extracted.linkedinUrl = liMatch[1];
    extracted.linkedinText = `LinkedIn Profile: ${liMatch[1]}`;
  } else if (/linkedin|about section|headline/i.test(text) && text.length > 50) {
    extracted.linkedinText = text;
  }

  // 4. Target Role & 10-field JD extraction with verified verbatim provenance
  const jdFacts = extractJdFacts(text);
  if (jdFacts.role.status === 'extracted' && jdFacts.role.value) {
    extracted.targetRole = jdFacts.role.value;
  }

  // 5. Project Extraction
  const hasProjectKeywords = /project|repo|deployed|live url|built|portfolio/i.test(text);
  const repoMatch = text.match(/https?:\/\/(?:www\.)?github\.com\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+/i);
  const liveUrlMatch = text.match(/https?:\/\/(?!(?:www\.)?(?:github|leetcode|hackerrank|linkedin)\.com)[a-zA-Z0-9.-]+\.[a-z]{2,}(?:\/[^\s]*)?/i);

  if (hasProjectKeywords && (repoMatch || liveUrlMatch)) {
    let title = 'Featured Project';
    if (repoMatch) {
      const parts = repoMatch[0].split('/');
      title = parts[parts.length - 1] || 'Featured Project';
    }
    extracted.project = {
      title,
      repoUrl: repoMatch ? repoMatch[0] : undefined,
      liveUrl: liveUrlMatch ? liveUrlMatch[0] : undefined,
      description: text.length > 20 ? text : `Project repository: ${repoMatch?.[0] ?? ''}`,
    };
  }

  // 6. Name Extraction (require explicit intro phrasing and reject trailing verbs like "looking")
  const nameMatch = text.match(/(?:my name is|i am|call me)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)(?=\s*(?:[,.;!]|and|looking|seeking|targeting|applying|from|$))/);
  if (nameMatch?.[1]) {
    const candidateName = nameMatch[1].trim();
    if (!/\b(looking|seeking|interested|applying)\b/i.test(candidateName)) {
      extracted.displayName = candidateName;
    }
  }

  // Compose friendly assistant reply
  const updates: string[] = [];
  if (extracted.displayName) updates.push(`your name as **${extracted.displayName}**`);
  if (extracted.targetRole) updates.push(`target role as **${extracted.targetRole}**`);
  if (extracted.github) updates.push(`GitHub profile as **@${extracted.github}**`);
  if (extracted.leetcodeUrl) updates.push(`coding profile as **${extracted.leetcodeUrl}**`);
  if (extracted.linkedinUrl || extracted.linkedinText) updates.push(`LinkedIn details`);
  if (extracted.project) updates.push(`project **${extracted.project.title}**`);

  let reply = '';
  if (updates.length > 0) {
    reply = `Got it! I've updated ${updates.join(', ')} ✅ in your live profile.`;
    const missing: string[] = [];
    if (!extracted.github && !current.github) missing.push('your GitHub profile URL');
    if (!extracted.targetRole && !current.targetRole) missing.push('your target role');
    if (!current.resumePath) missing.push('your resume (.pdf or .docx)');
    if (missing.length > 0) {
      reply += ` To further raise your Readiness Score, you can also share ${missing.slice(0, 2).join(' or ')}.`;
    } else {
      reply += ' Your profile is in great shape! You can review your dashboard whenever you are ready.';
    }
  } else {
    reply = "I received your message! You can provide your GitHub username, target role (e.g. 'Software Engineer'), LeetCode profile URL, or attach your resume (.pdf or .docx) using the button below.";
  }

  return { extracted, jdFacts, reply };
}

function sanitizeFact<T>(
  input: string,
  candidate: unknown,
  fallback: ExtractedFact<T>,
  validateValue: (value: unknown) => T | null,
): ExtractedFact<T> {
  if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) {
    return fallback;
  }
  const rec = candidate as Record<string, unknown>;
  const verifiedSource = verifySourcePhrase(input, rec.sourcePhrase);
  const validValue = validateValue(rec.value);
  if (verifiedSource && validValue !== null) {
    return {
      value: validValue,
      status: 'extracted',
      sourcePhrase: verifiedSource,
    };
  }
  return fallback;
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function readNonEmptyStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const cleaned = value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim());
  return cleaned.length > 0 ? cleaned : null;
}

function mergeVerifiedJdFacts(input: string, llmFacts: unknown, fallback: JdExtractionResult): JdExtractionResult {
  if (typeof llmFacts !== 'object' || llmFacts === null || Array.isArray(llmFacts)) {
    return fallback;
  }
  const raw = llmFacts as Record<string, unknown>;
  const allowedCompanyTypes = new Set(['product_based', 'startup', 'service_based', 'other']);
  const allowedSeniorities = new Set(['intern', 'junior', 'mid', 'senior', 'lead']);

  return {
    role: sanitizeFact(input, raw.role, fallback.role, readNonEmptyString),
    company: sanitizeFact(input, raw.company, fallback.company, readNonEmptyString),
    companyType: sanitizeFact(input, raw.companyType, fallback.companyType, (v) =>
      typeof v === 'string' && allowedCompanyTypes.has(v) ? (v as JdExtractionResult['companyType']['value']) : null,
    ),
    seniority: sanitizeFact(input, raw.seniority, fallback.seniority, (v) =>
      typeof v === 'string' && allowedSeniorities.has(v) ? (v as JdExtractionResult['seniority']['value']) : null,
    ),
    experienceRange: sanitizeFact(input, raw.experienceRange, fallback.experienceRange, readNonEmptyString),
    responsibilities: sanitizeFact(input, raw.responsibilities, fallback.responsibilities, readNonEmptyStringArray),
    essentialRequirements: sanitizeFact(input, raw.essentialRequirements, fallback.essentialRequirements, readNonEmptyStringArray),
    preferredRequirements: sanitizeFact(input, raw.preferredRequirements, fallback.preferredRequirements, readNonEmptyStringArray),
    location: sanitizeFact(input, raw.location, fallback.location, readNonEmptyString),
    rounds: sanitizeFact(input, raw.rounds, fallback.rounds, readNonEmptyStringArray),
  };
}

async function tryLlmExtraction(
  message: string,
  current: Record<string, unknown> = {}
): Promise<ParseIntentResponse | null> {
  const apiKey = process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY;
  if (!apiKey) return null;

  const isGroq = Boolean(process.env.GROQ_API_KEY);
  const endpoint = isGroq
    ? 'https://api.groq.com/openai/v1/chat/completions'
    : 'https://api.openai.com/v1/chat/completions';
  const model = isGroq ? 'llama-3.3-70b-versatile' : 'gpt-4o-mini';

  const systemPrompt = `You are an intake assistant for a placement readiness copilot.
Extract user information and job description facts from their message into structured JSON:
{
  "extracted": {
    "targetRole": "Role name or null",
    "github": "clean GitHub username without @ or full URL, or null",
    "leetcodeUrl": "LeetCode/HackerRank URL or null",
    "linkedinText": "LinkedIn URL or bio text or null",
    "linkedinUrl": "LinkedIn URL or null",
    "displayName": "User full name or null",
    "project": {
      "title": "Project name or null",
      "repoUrl": "GitHub repo URL or null",
      "liveUrl": "Live deployed URL or null",
      "description": "Short description or null"
    }
  },
  "jdFacts": {
    "role": { "value": "string or null", "status": "extracted|unknown", "sourcePhrase": "exact verbatim substring from user message or null" },
    "company": { "value": "string or null", "status": "extracted|unknown", "sourcePhrase": "exact verbatim substring or null" },
    "companyType": { "value": "product_based|startup|service_based|other|null", "status": "extracted|unknown", "sourcePhrase": "exact verbatim substring or null" },
    "seniority": { "value": "intern|junior|mid|senior|lead|null", "status": "extracted|unknown", "sourcePhrase": "exact verbatim substring or null" },
    "experienceRange": { "value": "string or null", "status": "extracted|unknown", "sourcePhrase": "exact verbatim substring or null" },
    "responsibilities": { "value": ["string"] or null, "status": "extracted|unknown", "sourcePhrase": "exact verbatim substring or null" },
    "essentialRequirements": { "value": ["string"] or null, "status": "extracted|unknown", "sourcePhrase": "exact verbatim substring or null" },
    "preferredRequirements": { "value": ["string"] or null, "status": "extracted|unknown", "sourcePhrase": "exact verbatim substring or null" },
    "location": { "value": "string or null", "status": "extracted|unknown", "sourcePhrase": "exact verbatim substring or null" },
    "rounds": { "value": ["string"] or null, "status": "extracted|unknown", "sourcePhrase": "exact verbatim substring or null" }
  },
  "reply": "Concise, factual 1-2 sentence response acknowledging extracted fields."
}
Never invent values or sourcePhrases not present verbatim in the input; mark missing fields as status "unknown" with null value and null sourcePhrase. Return valid JSON only.`;

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: `Current profile: ${JSON.stringify(current)}\nUser message: ${message}` },
        ],
        temperature: 0.1,
        response_format: { type: 'json_object' },
      }),
    });

    if (!res.ok) return null;
    const data = await res.json();
    const content = data.choices?.[0]?.message?.content;
    if (!content) return null;

    const parsed = JSON.parse(content) as Partial<ParseIntentResponse>;
    if (parsed.extracted && typeof parsed.reply === 'string') {
      if (parsed.extracted.github) {
        parsed.extracted.github = normalizeGithubUsername(parsed.extracted.github);
      }
      const heuristicFacts = extractJdFacts(message);
      const verifiedJdFacts = mergeVerifiedJdFacts(message, parsed.jdFacts, heuristicFacts);
      const normalizedExtracted: ExtractedIntent = {
        ...parsed.extracted,
        targetRole: verifiedJdFacts.role.status === 'extracted' && verifiedJdFacts.role.value
          ? verifiedJdFacts.role.value
          : undefined,
      };
      return {
        extracted: normalizedExtracted,
        jdFacts: verifiedJdFacts,
        reply: parsed.reply,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const rawBody: unknown = await request.json().catch(() => null);
    if (typeof rawBody !== 'object' || rawBody === null || Array.isArray(rawBody)) {
      return NextResponse.json(
        { error: 'A valid JSON request body is required.' },
        { status: 400 },
      );
    }
    const body = rawBody as Record<string, unknown>;
    const message = typeof body.message === 'string' ? body.message : '';
    const current =
      typeof body.current === 'object' && body.current !== null && !Array.isArray(body.current)
        ? (body.current as Record<string, unknown>)
        : {};

    if (!message.trim()) {
      return NextResponse.json({
        extracted: {},
        jdFacts: extractJdFacts(''),
        reply: 'Please type a role, message, or job description to analyze.',
      });
    }

    // Try LLM parsing first, fallback to heuristics
    const llmResult = await tryLlmExtraction(message, current);
    if (llmResult) {
      return NextResponse.json(llmResult);
    }

    const heuristicResult = extractWithHeuristics(message, current);
    return NextResponse.json(heuristicResult);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json(
      { error: `Intent parsing error: ${message}` },
      { status: 500 }
    );
  }
}
