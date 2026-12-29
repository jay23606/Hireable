import { NextRequest, NextResponse } from 'next/server';
import { createServerSessionClient } from '@/lib/supabase-session-server';
import { createSupabaseServiceClient } from '@/lib/supabase-service-server';
import {
  CONFIRMED_APPLICATION_STATUS_VALUES,
  collectApplicationStudentIds,
  normalizeMsotJobAuditLogs,
  type MsotJobLifecycleAction,
} from '@/lib/msot-jobs';

export const runtime = 'nodejs';

type NotificationKind =
  | 'msot_job_published'
  | 'msot_job_updated'
  | 'msot_job_unpublished'
  | 'msot_job_retired'
  | 'msot_job_restored'
  | 'msot_job_deleted';

interface AuditRequestBody {
  jobId?: unknown;
  action?: unknown;
  previousStatus?: unknown;
  nextStatus?: unknown;
  title?: unknown;
  company?: unknown;
  summary?: unknown;
  changes?: unknown;
  applicantUserIds?: unknown;
}

const VALID_ACTIONS = new Set<MsotJobLifecycleAction>([
  'created',
  'updated',
  'published',
  'unpublished',
  'retired',
  'restored',
  'deleted',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readTrimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function resolveNotificationMeta(
  action: MsotJobLifecycleAction,
  title: string,
  company: string,
  nextStatus: string | null,
): { kind: NotificationKind; title: string; message: string; notifyAllStudents: boolean } | null {
  const roleLabel = company ? `${title} at ${company}` : title;
  if (action === 'published' || (action === 'created' && nextStatus === 'published')) {
    return {
      kind: 'msot_job_published',
      title: 'New official MSOT role',
      message: `${roleLabel} is now open for applications on the job board.`,
      notifyAllStudents: true,
    };
  }
  if (action === 'updated') {
    return {
      kind: 'msot_job_updated',
      title: 'MSOT role updated',
      message: `Details for ${roleLabel} were updated by the placement team.`,
      notifyAllStudents: false,
    };
  }
  if (action === 'unpublished') {
    return {
      kind: 'msot_job_unpublished',
      title: 'MSOT role temporarily paused',
      message: `${roleLabel} was moved back to draft by the placement team.`,
      notifyAllStudents: false,
    };
  }
  if (action === 'retired') {
    return {
      kind: 'msot_job_retired',
      title: 'MSOT role retired',
      message: `${roleLabel} is no longer accepting new applications.`,
      notifyAllStudents: false,
    };
  }
  if (action === 'restored') {
    return {
      kind: 'msot_job_restored',
      title: 'MSOT role restored',
      message: `${roleLabel} was restored to draft status for review.`,
      notifyAllStudents: false,
    };
  }
  if (action === 'deleted') {
    return {
      kind: 'msot_job_deleted',
      title: 'MSOT role removed',
      message: `${roleLabel} was removed by the placement team.`,
      notifyAllStudents: false,
    };
  }
  return null;
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const supabase = createServerSessionClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Your session is invalid or expired.' }, { status: 401 });
    }

    const adminClient = createSupabaseServiceClient();
    const { data: profile, error: profileError } = await adminClient
      .from('profiles')
      .select('id, role, display_name, email')
      .eq('id', user.id)
      .maybeSingle();

    if (profileError || !profile || profile.role !== 'admin') {
      return NextResponse.json({ error: 'Unauthorized: MSOT admin access required.' }, { status: 403 });
    }

    const rawBody: unknown = await request.json().catch(() => null);
    const body: AuditRequestBody = isRecord(rawBody) ? rawBody : {};

    const jobId = readTrimmed(body.jobId);
    const rawAction = readTrimmed(body.action).toLowerCase() as MsotJobLifecycleAction;
    const previousStatus = readTrimmed(body.previousStatus) || null;
    const nextStatus = readTrimmed(body.nextStatus) || null;
    const title = readTrimmed(body.title) || 'MSOT role';
    const company = readTrimmed(body.company);
    const summary = readTrimmed(body.summary);
    const changes = isRecord(body.changes) ? body.changes : {};

    if (!jobId) {
      return NextResponse.json({ error: 'jobId is required.' }, { status: 400 });
    }
    if (!VALID_ACTIONS.has(rawAction)) {
      return NextResponse.json({ error: 'Invalid MSOT job lifecycle action.' }, { status: 400 });
    }
    if (!summary) {
      return NextResponse.json({ error: 'Audit summary is required.' }, { status: 400 });
    }

    const actorName = readTrimmed(profile.display_name)
      || readTrimmed(profile.email).split('@')[0]
      || 'MSOT Staff';

    const { data: insertedAudit, error: auditError } = await adminClient
      .from('msot_job_audit_logs')
      .insert({
        job_id: jobId,
        action: rawAction,
        previous_status: previousStatus,
        next_status: nextStatus,
        actor_id: user.id,
        actor_name: actorName,
        summary,
        changes,
      })
      .select('id,job_id,action,previous_status,next_status,actor_id,actor_name,summary,created_at')
      .maybeSingle();

    if (auditError || !insertedAudit) {
      return NextResponse.json(
        { error: auditError?.message || 'Failed to record job audit log.' },
        { status: 500 },
      );
    }

    const [auditLog] = normalizeMsotJobAuditLogs([insertedAudit]);
    const notificationMeta = resolveNotificationMeta(rawAction, title, company, nextStatus);
    let notifiedCount = 0;
    let notificationWarning: string | null = null;

    if (notificationMeta) {
      try {
        let recipientIds: string[] = [];

        if (notificationMeta.notifyAllStudents) {
          const { data: students, error: studentsError } = await adminClient
            .from('profiles')
            .select('id')
            .eq('role', 'student');
          if (studentsError) throw studentsError;
          recipientIds = Array.isArray(students)
            ? Array.from(
                new Set(
                  students
                    .map((row) => (isRecord(row) ? readTrimmed(row.id) : ''))
                    .filter(Boolean),
                ),
              )
            : [];
        } else if (rawAction === 'deleted') {
          const candidateIds = Array.isArray(body.applicantUserIds)
            ? Array.from(new Set(body.applicantUserIds.map(readTrimmed).filter(Boolean)))
            : [];
          if (candidateIds.length > 0) {
            const { data: students, error: studentsError } = await adminClient
              .from('profiles')
              .select('id')
              .eq('role', 'student')
              .in('id', candidateIds);
            if (studentsError) throw studentsError;
            recipientIds = Array.isArray(students)
              ? students
                  .map((row) => (isRecord(row) ? readTrimmed(row.id) : ''))
                  .filter(Boolean)
              : [];
          }
        } else {
          const { data: applications, error: appsError } = await adminClient
            .from('application_tracker')
            .select('student_id,job_id,status,applied_at,created_at')
            .eq('job_id', jobId)
            .in('status', [...CONFIRMED_APPLICATION_STATUS_VALUES]);
          if (appsError) throw appsError;
          recipientIds = collectApplicationStudentIds(applications);
        }

        if (recipientIds.length > 0) {
          const rows = recipientIds.map((studentId) => ({
            student_id: studentId,
            job_id: rawAction === 'deleted' ? null : jobId,
            kind: notificationMeta.kind,
            title: notificationMeta.title,
            message: notificationMeta.message,
          }));
          const { error: notifyError } = await adminClient
            .from('student_notifications')
            .insert(rows);
          if (notifyError) throw notifyError;
          notifiedCount = rows.length;
        }
      } catch (notifyErr: unknown) {
        notificationWarning = notifyErr instanceof Error
          ? `Audit saved, but student notifications failed: ${notifyErr.message}`
          : 'Audit saved, but student notifications failed.';
      }
    }

    return NextResponse.json({
      success: true,
      auditLog: auditLog ?? null,
      notifiedCount,
      warning: notificationWarning,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to record job lifecycle event.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
