import { redirect } from 'next/navigation';
import { AdminJobsWorkspace } from '@/components/admin/AdminJobsWorkspace';
import { hasAdminRole } from '@/lib/admin-dashboard';
import { DISCOVERED_JOB_COLUMNS, normalizeDiscoveredJobs } from '@/lib/discovered-jobs';
import {
  CONFIRMED_APPLICATION_STATUS_VALUES,
  buildMsotJobApplicantView,
  collectApplicationStudentIds,
  normalizeMsotJobAuditLogs,
  type MsotJobAuditLog,
  type MsotJobWithApplicants,
} from '@/lib/msot-jobs';
import { createServerSessionClient } from '@/lib/supabase-session-server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface AdminJobData {
  jobs: MsotJobWithApplicants[];
  error: string | null;
  auditLogs: MsotJobAuditLog[];
  auditError: string | null;
}

async function loadAdminJobs(): Promise<AdminJobData> {
  const supabase = createServerSessionClient();
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) redirect('/auth?redirectTo=/admin-jobs');

  const { data: adminProfile, error: profileError } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', authData.user.id)
    .maybeSingle();
  const profileValue: unknown = adminProfile;
  if (profileError || !hasAdminRole(profileValue)) redirect('/dashboard');

  const [{ data: jobData, error: jobsError }, { data: auditData, error: auditQueryError }] = await Promise.all([
    supabase
      .from('discovered_jobs')
      .select(DISCOVERED_JOB_COLUMNS)
      .eq('is_msot_post', true)
      .order('posted_at', { ascending: false }),
    supabase
      .from('msot_job_audit_logs')
      .select('id,job_id,action,previous_status,next_status,actor_id,actor_name,summary,created_at')
      .order('created_at', { ascending: false })
      .limit(25),
  ]);

  const auditLogs = auditQueryError ? [] : normalizeMsotJobAuditLogs(auditData as unknown);
  const auditError = auditQueryError ? 'Audit history could not be loaded.' : null;

  if (jobsError) return { jobs: [], error: 'MSOT jobs could not be loaded.', auditLogs, auditError };
  const jobsValue: unknown = jobData;
  const jobIds = normalizeDiscoveredJobs(jobsValue).map((job) => job.id);
  if (jobIds.length === 0) return { jobs: [], error: null, auditLogs, auditError };

  const { data: applicationData, error: applicationsError } = await supabase
    .from('application_tracker')
    .select('student_id,job_id,status,applied_at,created_at')
    .in('job_id', jobIds)
    .in('status', [...CONFIRMED_APPLICATION_STATUS_VALUES])
    .order('applied_at', { ascending: false });

  if (applicationsError) {
    return {
      jobs: buildMsotJobApplicantView(jobsValue, [], []),
      error: 'Applicant activity could not be loaded.',
      auditLogs,
      auditError,
    };
  }

  const applicationsValue: unknown = applicationData;
  const studentIds = collectApplicationStudentIds(applicationsValue);
  if (studentIds.length === 0) {
    return { jobs: buildMsotJobApplicantView(jobsValue, applicationsValue, []), error: null, auditLogs, auditError };
  }

  const { data: profileData, error: applicantsError } = await supabase
    .from('profiles')
    .select('id,display_name,email')
    .in('id', studentIds);

  if (applicantsError) {
    return {
      jobs: buildMsotJobApplicantView(jobsValue, applicationsValue, []),
      error: 'Applicant identities could not be loaded.',
      auditLogs,
      auditError,
    };
  }

  const profilesValue: unknown = profileData;
  return {
    jobs: buildMsotJobApplicantView(jobsValue, applicationsValue, profilesValue),
    error: null,
    auditLogs,
    auditError,
  };
}

export default async function AdminJobsPage() {
  const { jobs, error, auditLogs, auditError } = await loadAdminJobs();
  return (
    <AdminJobsWorkspace
      jobs={jobs}
      loadError={error}
      auditLogs={auditLogs}
      auditError={auditError}
    />
  );
}
