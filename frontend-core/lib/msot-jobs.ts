import { normalizeDiscoveredJobs } from '@/lib/discovered-jobs';
import type { DiscoveredJob } from '@/types';

type UnknownRecord = Record<string, unknown>;

export const CONFIRMED_APPLICATION_STATUS_VALUES = [
  'applied',
  'shortlisted',
  'interview',
  'interviewing',
  'offer',
  'rejected',
  'Applied',
  'Shortlisted',
  'Interview',
  'Interviewing',
  'Offer',
  'Rejected',
] as const;

const CONFIRMED_STATUS_SET = new Set([
  'applied',
  'shortlisted',
  'interview',
  'interviewing',
  'offer',
  'rejected',
]);

const STATUS_RANK: Record<string, number> = {
  applied: 1,
  shortlisted: 2,
  interview: 3,
  interviewing: 3,
  rejected: 4,
  offer: 5,
};

export type MsotJobLifecycleAction =
  | 'created'
  | 'updated'
  | 'published'
  | 'unpublished'
  | 'retired'
  | 'restored'
  | 'deleted';

export interface MsotJobAuditLog {
  id: string;
  jobId: string;
  action: MsotJobLifecycleAction;
  previousStatus: string | null;
  nextStatus: string | null;
  actorId: string | null;
  actorName: string;
  summary: string;
  createdAt: string;
}

export interface MsotApplicant {
  userId: string;
  displayName: string;
  email: string;
  status: string;
  appliedAt: string;
}

export interface MsotJobWithApplicants extends DiscoveredJob {
  applicants: MsotApplicant[];
}

interface ApplicationRecord {
  studentId: string;
  jobId: string;
  status: string;
  appliedAt: string;
}

interface ProfileRecord {
  id: string;
  displayName: string;
  email: string;
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isLifecycleAction(value: string): value is MsotJobLifecycleAction {
  return value === 'created'
    || value === 'updated'
    || value === 'published'
    || value === 'unpublished'
    || value === 'retired'
    || value === 'restored'
    || value === 'deleted';
}

export function isConfirmedApplicationStatus(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return CONFIRMED_STATUS_SET.has(normalized);
}

function normalizeApplicationRecords(value: unknown): ApplicationRecord[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((item): ApplicationRecord[] => {
    if (!isRecord(item)) return [];
    const studentId = readString(item.student_id);
    const jobId = readString(item.job_id);
    const rawStatus = readString(item.status).toLowerCase();
    if (!studentId || !jobId || !isConfirmedApplicationStatus(rawStatus)) return [];

    return [{
      studentId,
      jobId,
      status: rawStatus === 'interviewing' ? 'interview' : rawStatus,
      appliedAt: readString(item.applied_at) || readString(item.created_at),
    }];
  });
}

function timeValue(value: string): number {
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function shouldReplaceApplication(existing: ApplicationRecord, candidate: ApplicationRecord): boolean {
  const existingTime = timeValue(existing.appliedAt);
  const candidateTime = timeValue(candidate.appliedAt);
  if (candidateTime !== existingTime) return candidateTime > existingTime;
  return (STATUS_RANK[candidate.status] ?? 0) > (STATUS_RANK[existing.status] ?? 0);
}

function dedupeConfirmedApplications(records: ApplicationRecord[]): ApplicationRecord[] {
  const byJobAndStudent = new Map<string, ApplicationRecord>();
  for (const record of records) {
    const key = `${record.jobId}\0${record.studentId}`;
    const existing = byJobAndStudent.get(key);
    if (!existing || shouldReplaceApplication(existing, record)) {
      byJobAndStudent.set(key, record);
    }
  }
  return Array.from(byJobAndStudent.values());
}

function normalizeProfileRecords(value: unknown): ProfileRecord[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((item): ProfileRecord[] => {
    if (!isRecord(item)) return [];
    const id = readString(item.id);
    if (!id) return [];

    return [{
      id,
      displayName: readString(item.display_name),
      email: readString(item.email),
    }];
  });
}

export function collectApplicationStudentIds(value: unknown): string[] {
  const confirmed = dedupeConfirmedApplications(normalizeApplicationRecords(value));
  return Array.from(new Set(confirmed.map((application) => application.studentId)));
}

export function buildMsotJobApplicantView(
  jobsValue: unknown,
  applicationsValue: unknown,
  profilesValue: unknown,
): MsotJobWithApplicants[] {
  const jobs = normalizeDiscoveredJobs(jobsValue).filter((job) => job.is_msot_post);
  const applications = dedupeConfirmedApplications(normalizeApplicationRecords(applicationsValue));
  const profiles = new Map(normalizeProfileRecords(profilesValue).map((profile) => [profile.id, profile]));

  return jobs.map((job): MsotJobWithApplicants => {
    const applicants = applications
      .filter((application) => application.jobId === job.id)
      .map((application): MsotApplicant => {
        const profile = profiles.get(application.studentId);
        return {
          userId: application.studentId,
          displayName: profile?.displayName || `Candidate ${application.studentId.slice(0, 8)}`,
          email: profile?.email || '',
          status: application.status,
          appliedAt: application.appliedAt,
        };
      })
      .sort((first, second) => timeValue(second.appliedAt) - timeValue(first.appliedAt));

    return { ...job, applicants };
  });
}

export function normalizeMsotJobAuditLogs(value: unknown): MsotJobAuditLog[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((item): MsotJobAuditLog[] => {
      if (!isRecord(item)) return [];
      const id = readString(item.id);
      const jobId = readString(item.job_id);
      const rawAction = readString(item.action).toLowerCase();
      const summary = readString(item.summary);
      if (!id || !jobId || !isLifecycleAction(rawAction) || !summary) return [];

      return [{
        id,
        jobId,
        action: rawAction,
        previousStatus: readString(item.previous_status) || null,
        nextStatus: readString(item.next_status) || null,
        actorId: readString(item.actor_id) || null,
        actorName: readString(item.actor_name) || 'MSOT Staff',
        summary,
        createdAt: readString(item.created_at),
      }];
    })
    .sort((first, second) => timeValue(second.createdAt) - timeValue(first.createdAt));
}
