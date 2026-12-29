import { redirect } from 'next/navigation';
import { createClient } from '@supabase/supabase-js';
import { AdminInterviewsWorkspace } from '@/components/admin/AdminInterviewsWorkspace';
import { hasAdminRole } from '@/lib/admin-dashboard';
import {
  normalizeFacultyVivas,
  type FacultyVivaRecord,
} from '@/lib/admin-interviews';
import { createServerSessionClient } from '@/lib/supabase-session-server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface FacultyVivaData {
  interviews: FacultyVivaRecord[];
  error: string | null;
  overrideHistoryError: string | null;
}

async function loadFacultyVivas(): Promise<FacultyVivaData> {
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

  try {
    // This completely bypasses RLS. ONLY use in protected admin server routes.
    const supabaseAdmin = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
        },
      }
    );

    const { data: completedVivas, error: sessionError } = await supabaseAdmin
      .from('interview_sessions')
      .select('*')
      .or('status.eq.completed,status.eq.complete,status.eq.finished,completed_at.not.is.null,result.not.is.null')
      .order('created_at', { ascending: false });

    if (sessionError) {
      console.error('Admin Viva Fetch Error:', sessionError);
      return {
        interviews: [],
        error: 'Completed viva sessions could not be loaded.',
        overrideHistoryError: null,
      };
    }

    const sessionRows = Array.isArray(completedVivas) ? completedVivas : [];
    const studentIds = Array.from(
      new Set(
        sessionRows.flatMap((item: Record<string, unknown>) => {
          const id = typeof item.student_id === 'string'
            ? item.student_id
            : typeof item.user_id === 'string'
            ? item.user_id
            : null;
          return id ? [id] : [];
        }),
      ),
    );
    const interviewIds = sessionRows.flatMap((item: Record<string, unknown>) => (
      typeof item.id === 'string' && item.id.trim() ? [item.id.trim()] : []
    ));

    let candidateProfiles: unknown[] = [];
    if (studentIds.length > 0) {
      const { data: profilesData } = await supabaseAdmin
        .from('profiles')
        .select('id, display_name, email, github_username, role')
        .in('id', studentIds);
      if (profilesData) candidateProfiles = profilesData;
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

    return {
      interviews: normalizeFacultyVivas(completedVivas, candidateProfiles, overrideRows),
      error: null,
      overrideHistoryError,
    };
  } catch (err) {
    console.error('Admin Viva Fetch Error:', err);
    return {
      interviews: [],
      error: 'Completed viva sessions could not be loaded.',
      overrideHistoryError: null,
    };
  }
}

export default async function AdminInterviewsPage() {
  const { interviews, error, overrideHistoryError } = await loadFacultyVivas();
  return (
    <AdminInterviewsWorkspace
      interviews={interviews}
      loadError={error}
      overrideHistoryError={overrideHistoryError}
    />
  );
}
