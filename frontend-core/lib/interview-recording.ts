export const INTERVIEW_RECORDING_BUCKET = 'interview_recordings';

// Matches docs/PRIVACY_POLICY.md: signed recording URLs expire after 15 minutes.
export const INTERVIEW_RECORDING_SIGNED_URL_TTL_SECONDS = 15 * 60;

export const INTERVIEW_RECORDING_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
] as const;

export function selectInterviewRecordingMimeType(
  isTypeSupported: (mimeType: string) => boolean,
): string | null {
  for (const mimeType of INTERVIEW_RECORDING_MIME_TYPES) {
    if (isTypeSupported(mimeType)) return mimeType;
  }
  return null;
}

function sanitizePathSegment(value: string, label: string): string {
  const sanitized = value.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!sanitized) {
    throw new Error(`${label} is required to store the interview recording.`);
  }
  return sanitized;
}

export function createInterviewRecordingPath(
  userId: string,
  interviewId: string,
  recordingId: string,
): string {
  const owner = sanitizePathSegment(userId, 'User ID');
  const interview = sanitizePathSegment(interviewId, 'Interview ID');
  const recording = sanitizePathSegment(recordingId, 'Recording ID');
  return `${owner}/${interview}-${recording}.webm`;
}

const SIGNED_OR_PUBLIC_RECORDING_PATTERN = new RegExp(
  `/storage/v1/object/(?:sign|public|authenticated)/${INTERVIEW_RECORDING_BUCKET}/([^?#]+)`,
);

function decodeSafePath(rawPath: string): string | null {
  const normalized = rawPath.replace(/^\/+/, '');
  if (!normalized || normalized.includes('\\')) return null;
  const decodedSegments: string[] = [];
  for (const segment of normalized.split('/')) {
    if (!segment) continue;
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return null;
    }
    if (decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\')) {
      return null;
    }
    decodedSegments.push(decoded);
  }
  return decodedSegments.length > 0 ? decodedSegments.join('/') : null;
}

export function extractInterviewRecordingPath(value: unknown): string | null {
  const candidate = typeof value === 'string' ? value.trim() : '';
  if (!candidate) return null;

  if (/^https?:\/\//i.test(candidate)) {
    try {
      const url = new URL(candidate);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
      const match = url.pathname.match(SIGNED_OR_PUBLIC_RECORDING_PATTERN);
      return match && match[1] ? decodeSafePath(match[1]) : null;
    } catch {
      return null;
    }
  }

  // Reject URI schemes such as javascript:, data:, blob:, file:
  if (candidate.includes(':')) return null;

  const withoutLeadingSlash = candidate.replace(/^\/+/, '');
  const withoutBucketPrefix = withoutLeadingSlash.startsWith(`${INTERVIEW_RECORDING_BUCKET}/`)
    ? withoutLeadingSlash.slice(INTERVIEW_RECORDING_BUCKET.length + 1)
    : withoutLeadingSlash;

  if (!/^[a-zA-Z0-9._\-/]+$/.test(withoutBucketPrefix)) return null;
  if (!withoutBucketPrefix.includes('/') && !/\.(?:webm|mp3|wav|m4a|ogg|opus|mp4)$/i.test(withoutBucketPrefix)) {
    return null;
  }

  return decodeSafePath(withoutBucketPrefix);
}

function decodeBase64Url(segment: string): string | null {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(segment.length / 4) * 4, '=');
  try {
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(padded, 'base64').toString('utf8');
    }
    if (typeof atob === 'function') {
      return atob(padded);
    }
    return null;
  } catch {
    return null;
  }
}

export function isSignedRecordingUrlExpired(rawUrl: string, nowMs = Date.now()): boolean {
  try {
    const parsed = new URL(rawUrl);
    const token = parsed.searchParams.get('token');
    if (!token) return false;
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const decoded = decodeBase64Url(parts[1]);
    if (!decoded) return false;
    const payload: unknown = JSON.parse(decoded);
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return false;
    const exp = (payload as Record<string, unknown>).exp;
    if (typeof exp !== 'number' || !Number.isFinite(exp)) return false;
    return exp * 1000 <= nowMs;
  } catch {
    return false;
  }
}

export function clampRecordingSignedUrlTtl(ttlSeconds?: number): number {
  if (typeof ttlSeconds !== 'number' || !Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
    return INTERVIEW_RECORDING_SIGNED_URL_TTL_SECONDS;
  }
  return Math.min(Math.floor(ttlSeconds), INTERVIEW_RECORDING_SIGNED_URL_TTL_SECONDS);
}

export type InterviewAudioStatus =
  | 'available'
  | 'expired'
  | 'missing'
  | 'error'
  | 'no_consent'
  | 'upload_failed'
  | 'text_mode';

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function formatAudioTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const totalSeconds = Math.floor(seconds);
  const hours = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  const mmss = `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  return hours > 0 ? `${hours}:${mmss}` : mmss;
}

function formatVttTime(seconds: number): string {
  const safeMs = Math.max(0, Math.round((Number.isFinite(seconds) ? seconds : 0) * 1000));
  const hours = Math.floor(safeMs / 3_600_000);
  const mins = Math.floor((safeMs % 3_600_000) / 60_000);
  const secs = Math.floor((safeMs % 60_000) / 1000);
  const ms = safeMs % 1000;
  return `${hours.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}.${ms.toString().padStart(3, '0')}`;
}

/**
 * Resolves a transcript timestamp to relative playback seconds.
 * Values > 100000 are treated as epoch milliseconds relative to baseEpochMs;
 * smaller values (including relative offsets >= 3600s) are treated as seconds.
 */
export function resolveTranscriptTimestampSeconds(
  timestamp: number,
  baseEpochMs = 0,
): number {
  if (!Number.isFinite(timestamp) || timestamp < 0) return 0;
  if (baseEpochMs > 100_000 && timestamp >= baseEpochMs) {
    return Math.max(0, (timestamp - baseEpochMs) / 1000);
  }
  if (timestamp > 100_000) {
    return 0;
  }
  return timestamp;
}

export function resolveAbsentAudioStatus(
  config?: unknown,
  result?: unknown,
): Exclude<InterviewAudioStatus, 'available' | 'expired' | 'error'> {
  const cfg = asRecord(config);
  const res = asRecord(result);

  const consentCandidates = [
    cfg.recording_consent,
    cfg.recordingConsent,
    res.recording_consent,
    res.recordingConsent,
  ];
  for (const candidate of consentCandidates) {
    if (candidate === false) return 'no_consent';
    if (typeof candidate === 'string') {
      const token = candidate.trim().toLowerCase();
      if (['declined', 'withdrawn', 'revoked', 'false', 'denied'].includes(token)) {
        return 'no_consent';
      }
    }
  }

  const uploadStatusCandidates = [
    cfg.audio_upload_status,
    cfg.recording_upload_status,
    res.audio_upload_status,
    res.recording_upload_status,
    res.audio_status,
    res.audioStatus,
  ];
  for (const candidate of uploadStatusCandidates) {
    if (typeof candidate === 'string') {
      const token = candidate.trim().toLowerCase();
      if (token === 'upload_failed' || token === 'failed' || token === 'error') {
        return 'upload_failed';
      }
      if (token === 'no_consent') return 'no_consent';
    }
  }
  if (res.audio_upload_failed === true || res.recording_upload_failed === true) {
    return 'upload_failed';
  }

  const modeCandidates = [cfg.mode, res.mode, cfg.type];
  for (const candidate of modeCandidates) {
    if (typeof candidate === 'string') {
      const token = candidate.trim().toLowerCase();
      if (['text', 'text_only', 'chat', 'coding', 'coding_only'].includes(token)) {
        return 'text_mode';
      }
    }
  }

  return 'missing';
}

export function buildTranscriptVtt(
  cues: ReadonlyArray<{ speaker: string; text: string; seconds: number }>,
): string | null {
  const validCues = cues
    .map((cue) => ({
      speaker: cue.speaker.trim(),
      text: cue.text.replace(/\r?\n/g, ' ').trim(),
      seconds: Math.max(0, Number.isFinite(cue.seconds) ? cue.seconds : 0),
    }))
    .filter((cue) => cue.text.length > 0);

  if (validCues.length === 0) return null;

  const lines = ['WEBVTT', ''];
  for (let i = 0; i < validCues.length; i += 1) {
    const current = validCues[i];
    const next = validCues[i + 1];
    const endSeconds = next && next.seconds > current.seconds ? next.seconds : current.seconds + 4;
    lines.push(`${formatVttTime(current.seconds)} --> ${formatVttTime(endSeconds)}`);
    lines.push(current.speaker ? `${current.speaker}: ${current.text}` : current.text);
    lines.push('');
  }
  return lines.join('\n');
}
