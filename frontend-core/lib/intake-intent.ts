import type { ProjectItem } from '@/types';
import { normalizeGithubUsername } from './onboarding';
import { extractJdFacts, type JdExtractionResult } from './jd-extraction';

export interface ExtractedIntent {
  targetRole?: string;
  github?: string;
  leetcodeUrl?: string;
  linkedinText?: string;
  linkedinUrl?: string;
  project?: ProjectItem;
  displayName?: string;
}

export interface ParseIntentResult {
  extracted: ExtractedIntent;
  jdFacts: JdExtractionResult;
  reply: string;
}

export async function parseConversationalIntent(
  message: string,
  current: {
    targetRole?: string;
    github?: string;
    leetcodeUrl?: string;
    linkedinText?: string;
    resumePath?: string | null;
    projectsCount?: number;
  }
): Promise<ParseIntentResult> {
  try {
    const res = await fetch('/api/profile/parse-intent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, current }),
    });
    if (res.ok) {
      const data = (await res.json()) as Partial<ParseIntentResult>;
      const fallbackFacts = extractJdFacts(message);
      return {
        extracted: data.extracted ?? {},
        jdFacts: data.jdFacts ?? fallbackFacts,
        reply: typeof data.reply === 'string' ? data.reply : 'Extracted details from your input.',
      };
    }
  } catch {
    // Graceful fallback to client-side heuristics if network error
  }

  // Client-side deterministic extraction fallback
  const text = message.trim();
  const jdFacts = extractJdFacts(text);
  const extracted: ExtractedIntent = {};

  const ghUrlMatch = text.match(/https?:\/\/(?:www\.)?github\.com\/([a-zA-Z0-9_-]+)/i);
  const ghExplicitMatch = text.match(/(?:github|gh)[:\s]+@?([a-zA-Z0-9_-]+)/i);
  if (ghUrlMatch) extracted.github = normalizeGithubUsername(ghUrlMatch[1]);
  else if (ghExplicitMatch) extracted.github = normalizeGithubUsername(ghExplicitMatch[1]);

  const lcMatch = text.match(/(https?:\/\/(?:www\.)?(?:leetcode|hackerrank|codeforces)\.com\/[^\s]+)/i);
  if (lcMatch) extracted.leetcodeUrl = lcMatch[1];

  const liMatch = text.match(/(https?:\/\/(?:www\.)?linkedin\.com\/in\/[^\s]+)/i);
  if (liMatch) {
    extracted.linkedinUrl = liMatch[1];
    extracted.linkedinText = `LinkedIn Profile: ${liMatch[1]}`;
  }

  if (jdFacts.role.status === 'extracted' && jdFacts.role.value) {
    extracted.targetRole = jdFacts.role.value;
  }

  return {
    extracted,
    jdFacts,
    reply: jdFacts.role.status === 'extracted'
      ? `Extracted role "${jdFacts.role.value}" and available JD facts. Review unknowns before starting.`
      : 'Reviewed your text. Unknown fields are marked clearly—fill or edit them before starting.',
  };
}
