import { redirect } from 'next/navigation';
import { AdminInterviewsWorkspace } from '@/components/admin/AdminInterviewsWorkspace';
import { hasAdminRole } from '@/lib/admin-dashboard';
import {
  ADMIN_INTERVIEW_COLUMNS,
  ADMIN_INTERVIEW_PAGE_SIZE,
  normalizeFacultyVivas,
  parseAdminInterviewPage,
  resolveInterviewAudioUrls,
  type FacultyVivaRecord,
} from '@/lib/admin-interviews';
import { INTERVIEW_RECORDING_BUCKET } from '@/lib/interview-recording';
import { createSupabaseServiceClient } from '@/lib/supabase-service-server';
import { createServerSessionClient } from '@/lib/supabase-session-server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface AdminInterviewsPageProps {
  searchParams?: { page?: string | string[] };
}

interface FacultyVivaData {
  interviews: FacultyVivaRecord[];
  error: string | null;
  profilesError: string | null;
  overrideHistoryError: string | null;
  page: number;
  pageSize: number;
  totalCount: number | null;
}

async function loadFacultyVivas(requestedPage: number): Promise<FacultyVivaData> {
  const supabase = createServerSessionClient();
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) redirect('/auth?redirectTo=/admin-interviews');

  const { data: adminProfile, error: profileError } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', authData.user.id)
    .maybeSingle();
  const adminProfileValue: unknown = adminProfile;
  if (profileError || !hasAdminRole(adminProfileValue)) redirect('/dashboard');

  const from = (requestedPage - 1) * ADMIN_INTERVIEW_PAGE_SIZE;
  const to = from + ADMIN_INTERVIEW_PAGE_SIZE - 1;

  try {
    const supabaseAdmin = createSupabaseServiceClient();

    const { data: completedVivas, error: sessionError, count } = await supabaseAdmin
      .from('interview_sessions')
      .select(ADMIN_INTERVIEW_COLUMNS, { count: 'exact' })
      .eq('status', 'completed')
      .order('completed_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .range(from, to);

    if (sessionError) {
      console.error('Admin Viva Fetch Error:', sessionError);
      return {
        interviews: [],
        error: 'Completed viva sessions could not be loaded.',
        profilesError: null,
        overrideHistoryError: null,
        page: requestedPage,
        pageSize: ADMIN_INTERVIEW_PAGE_SIZE,
        totalCount: null,
      };
    }

    const sessionRows = Array.isArray(completedVivas)
      ? (completedVivas as unknown as Array<Record<string, unknown>>)
      : [];
    const totalCount = typeof count === 'number' && Number.isFinite(count) ? count : sessionRows.length;
    const studentIds = Array.from(
      new Set(
        sessionRows.flatMap((item) => {
          const id = typeof item.student_id === 'string'
            ? item.student_id
            : typeof item.user_id === 'string'
              ? item.user_id
              : null;
          return id ? [id] : [];
        }),
      ),
    );
    const interviewIds = sessionRows.flatMap((item) => (
      typeof item.id === 'string' && item.id.trim() ? [item.id.trim()] : []
    ));

    let candidateProfiles: unknown[] = [];
    let profilesError: string | null = null;
    if (studentIds.length > 0) {
      const { data: profilesData, error: candidateProfilesError } = await supabaseAdmin
        .from('profiles')
        .select('id, display_name, email, github_username, role')
        .in('id', studentIds);
      if (candidateProfilesError) {
        console.error('Admin Viva Candidate Profiles Error:', candidateProfilesError);
        profilesError = 'Candidate profile details could not be loaded.';
      } else if (profilesData) {
        candidateProfiles = profilesData;
      }
    }

    let overrideRows: unknown[] = [];
    let overrideHistoryError: string | null = null;
    if (interviewIds.length > 0) {
      const { data: overridesData, error: overridesError } = await supabaseAdmin
        .from('interview_score_overrides')
        .select('id, interview_id, previous_score, override_score, reason, faculty_id, faculty_name, created_at')
        .in('interview_id', interviewIds)
        .order('created_at', { ascending: false });

      if (overridesError) {
        console.error('Admin Viva Override History Error:', overridesError);
        overrideHistoryError = 'Score override history could not be loaded.';
      } else if (overridesData) {
        overrideRows = overridesData;
      }
    }

    const normalized = normalizeFacultyVivas(completedVivas, candidateProfiles, overrideRows);
    const withFreshAudio = await resolveInterviewAudioUrls(
      normalized,
      supabaseAdmin.storage.from(INTERVIEW_RECORDING_BUCKET),
    );

    return {
      interviews: withFreshAudio,
      error: null,
      profilesError,
      overrideHistoryError,
      page: requestedPage,
      pageSize: ADMIN_INTERVIEW_PAGE_SIZE,
      totalCount,
    };
  } catch (err) {
    console.error('Admin Viva Fetch Error:', err);
    return {
      interviews: [],
      error: 'Completed viva sessions could not be loaded.',
      profilesError: null,
      overrideHistoryError: null,
      page: requestedPage,
      pageSize: ADMIN_INTERVIEW_PAGE_SIZE,
      totalCount: null,
    };
  }
}

export default async function AdminInterviewsPage({ searchParams }: AdminInterviewsPageProps) {
  const page = parseAdminInterviewPage(searchParams?.page);
  const data = await loadFacultyVivas(page);
  return (
    <AdminInterviewsWorkspace
      interviews={data.interviews}
      loadError={data.error}
      profilesError={data.profilesError}
      overrideHistoryError={data.overrideHistoryError}
      page={data.page}
      pageSize={data.pageSize}
      totalCount={data.totalCount}
    />
  );
}
