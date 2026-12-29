import { z } from 'zod';

export const MAX_PDF_BYTES = 10 * 1024 * 1024;
export const githubUsernamePattern = /^(?!.*--)[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i;

export const signupAccountSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name must be at least 2 characters.'),
  email: z.string().trim().email('Enter a valid email address.'),
  password: z.string().min(8, 'Password must be at least 8 characters.'),
});

export const signupProfileSchema = z.object({
  targetRole: z.string().trim().min(2, 'Target role is required.'),
  github: z.string().trim().transform(normalizeGithubUsername).pipe(
    z.string().regex(githubUsernamePattern, 'Enter a valid GitHub username or profile URL.'),
  ),
});

export type SignupAccountValues = z.infer<typeof signupAccountSchema>;
export type SignupProfileValues = z.input<typeof signupProfileSchema>;
export type NormalizedSignupProfile = z.output<typeof signupProfileSchema>;

export function validatePdf(file: File): string | null {
  const hasPdfExtension = file.name.toLowerCase().endsWith('.pdf');
  if (file.type !== 'application/pdf' && !hasPdfExtension) return 'Only PDF files are accepted.';
  if (file.size > MAX_PDF_BYTES) return 'PDF files must be 10 MB or smaller.';
  return null;
}

export function validateResumeFile(file: File): string | null {
  const name = file.name.toLowerCase();
  const isPdf = file.type === 'application/pdf' || name.endsWith('.pdf');
  const isDocx =
    file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    name.endsWith('.docx');
  if (!isPdf && !isDocx) return 'Only PDF (.pdf) and Word (.docx) files are accepted.';
  if (file.size > MAX_PDF_BYTES) return 'Document files must be 10 MB or smaller.';
  return null;
}

export function sanitizeUsername(value: string | null | undefined): string {
  if (!value) return '';
  let str = value.trim();
  if (!str) return '';

  // Remove leading @ if present
  str = str.replace(/^@+/, '');

  // Strip query params and hashes, remove trailing slashes
  str = str.split(/[?#]/, 1)[0].replace(/\/+$/, '');

  // Extract from common URL patterns:
  // e.g. https://github.com/username or https://leetcode.com/username or https://leetcode.com/u/username
  const urlMatch = str.match(/(?:github\.com|leetcode\.(?:com|cn)(?:\/u)?)\/([a-zA-Z0-9_\-\.]+)/i);
  if (urlMatch && urlMatch[1]) {
    return urlMatch[1];
  }

  // Handle generic http(s) URL where username is the last segment
  if (str.startsWith('http://') || str.startsWith('https://')) {
    try {
      const parsed = new URL(str);
      const segments = parsed.pathname.split('/').filter(Boolean);
      const last = segments[segments.length - 1];
      if (last && /^[a-zA-Z0-9_\-\.]+$/.test(last)) {
        return last;
      }
    } catch {
      // Fall through to regex
    }
  }

  // If it's already a clean username or has prefix
  const cleaned = str.replace(/^(?:https?:\/\/)?(?:www\.)?(?:github\.com|leetcode\.(?:com|cn))\/?/i, '');
  const segment = cleaned.replace(/^u\//i, '').split(/[/?#]/, 1)[0];
  return segment.replace(/^@+/, '').trim();
}

export function normalizeGithubUsername(value: string): string {
  return sanitizeUsername(value);
}

const LEETCODE_URL_PATTERN = /^(?:https?:\/\/)?(?:www\.)?leetcode\.(?:com|cn)\/(?:u\/)?([a-zA-Z0-9_\-.]+)$/i;
const BARE_HANDLE_PATTERN = /^@?([a-zA-Z0-9_\-.]+)$/;
const DOMAIN_WITH_PATH_PATTERN = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S+$/i;

export interface CodingProfileUrlResult {
  url: string | null;
  error: string | null;
}

/**
 * Extracts a LeetCode username only from LeetCode URLs or bare handles.
 * Returns '' for non-LeetCode URLs (e.g. Codeforces, portfolio sites).
 */
export function extractLeetCodeHandle(value: string | null | undefined): string {
  if (!value) return '';
  const cleaned = value.trim().split(/[?#]/, 1)[0].replace(/\/+$/, '');
  if (!cleaned) return '';

  const lcMatch = cleaned.match(LEETCODE_URL_PATTERN);
  if (lcMatch && lcMatch[1]) {
    return lcMatch[1];
  }

  const bareMatch = cleaned.match(BARE_HANDLE_PATTERN);
  if (bareMatch && bareMatch[1]) {
    return bareMatch[1];
  }

  return '';
}

/**
 * Normalizes coding profile inputs while preserving non-LeetCode http(s) URLs intact.
 * Bare handles are expanded to LeetCode profile URLs.
 */
export function normalizeCodingProfileUrl(value: string | null | undefined): CodingProfileUrlResult {
  if (!value) return { url: null, error: null };
  const raw = value.trim();
  if (!raw) return { url: null, error: null };

  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
        return { url: null, error: 'Enter a valid http(s) URL or LeetCode username.' };
      }
      return { url: raw, error: null };
    } catch {
      return { url: null, error: 'Enter a valid http(s) URL or LeetCode username.' };
    }
  }

  if (DOMAIN_WITH_PATH_PATTERN.test(raw)) {
    const withScheme = `https://${raw}`;
    try {
      const parsed = new URL(withScheme);
      if (parsed.hostname) {
        return { url: withScheme, error: null };
      }
    } catch {
      return { url: null, error: 'Enter a valid http(s) URL or LeetCode username.' };
    }
  }

  if (raw.includes(':') || raw.includes('/')) {
    return { url: null, error: 'Enter a valid http(s) URL or LeetCode username.' };
  }

  const bareMatch = raw.match(BARE_HANDLE_PATTERN);
  if (bareMatch && bareMatch[1]) {
    return { url: `https://leetcode.com/u/${bareMatch[1]}`, error: null };
  }

  return { url: null, error: 'Enter a valid http(s) URL or LeetCode username.' };
}

export const normalizeUsername = sanitizeUsername;
export const sanitizeGithubUsername = sanitizeUsername;
export const sanitizeLeetcodeUsername = sanitizeUsername;
