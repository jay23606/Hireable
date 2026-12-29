import { NextRequest, NextResponse } from 'next/server';
import { AccessToken } from 'livekit-server-sdk';

import { createServerSessionClient } from '@/lib/supabase-session-server';
import { createSupabaseServiceClient } from '@/lib/supabase-service-server';

export const runtime = 'nodejs';

interface ResumeRequestBody {
  interviewId?: unknown;
}

function isValidLiveKitUrl(value: string): boolean {
  try {
    const protocol = new URL(value).protocol;
    return protocol === 'wss:' || protocol === 'ws:';
  } catch {
    return false;
  }
}

export async function POST(request: NextRequest) {
  try {
    const supabase = createServerSessionClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Your session is invalid or expired.' }, { status: 401 });
    }

    const payload: unknown = await request.json().catch(() => null);
    const body: ResumeRequestBody =
      typeof payload === 'object' && payload !== null && !Array.isArray(payload)
        ? (payload as ResumeRequestBody)
        : {};

    const interviewId = typeof body.interviewId === 'string' ? body.interviewId.trim() : '';
    if (!interviewId) {
      return NextResponse.json({ error: 'interviewId is required.' }, { status: 400 });
    }

    const adminClient = createSupabaseServiceClient();
    const { data: sessionRow, error: queryError } = await adminClient
      .from('interview_sessions')
      .select('id, user_id, student_id, livekit_room_name, target_role, config, status, transcript, started_at')
      .eq('id', interviewId)
      .or(`user_id.eq.${user.id},student_id.eq.${user.id}`)
      .maybeSingle();

    if (queryError) {
      return NextResponse.json({ error: 'Failed to look up interview session.' }, { status: 500 });
    }
    if (!sessionRow) {
      return NextResponse.json({ error: 'Interview session not found.' }, { status: 404 });
    }

    const status = typeof sessionRow.status === 'string' ? sessionRow.status.toLowerCase() : '';
    if (status === 'completed' || status === 'abandoned') {
      return NextResponse.json(
        { error: `Interview session is already ${status} and cannot be resumed.` },
        { status: 409 },
      );
    }

    const roomName =
      typeof sessionRow.livekit_room_name === 'string' ? sessionRow.livekit_room_name.trim() : '';
    if (!roomName) {
      return NextResponse.json(
        { error: 'Interview session is missing its LiveKit room identifier.' },
        { status: 409 },
      );
    }

    const rawApiKey = process.env.LIVEKIT_API_KEY?.trim() || '';
    const rawApiSecret = process.env.LIVEKIT_API_SECRET?.trim() || '';
    const wsUrl = (process.env.NEXT_PUBLIC_LIVEKIT_URL || process.env.LIVEKIT_URL || '').trim();
    if (!rawApiKey || !rawApiSecret || !isValidLiveKitUrl(wsUrl)) {
      return NextResponse.json(
        { error: 'LiveKit resume credentials are not configured on the server.' },
        { status: 503 },
      );
    }

    const cfg =
      sessionRow.config && typeof sessionRow.config === 'object' && !Array.isArray(sessionRow.config)
        ? (sessionRow.config as Record<string, unknown>)
        : {};
    const durationMinutes = cfg.durationMinutes === 20 ? 20 : 15;

    const at = new AccessToken(rawApiKey, rawApiSecret, {
      identity: `student_${user.id}`,
      name: user.email?.split('@')[0] || 'Student',
      metadata: JSON.stringify({ interviewId, role: 'student', resumed: true }),
      ttl: (durationMinutes + 15) * 60,
    });

    at.addGrant({
      roomJoin: true,
      room: roomName,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });

    const token = await at.toJwt();

    return NextResponse.json({
      interviewId,
      roomName,
      serverUrl: wsUrl,
      token,
      targetRole: typeof sessionRow.target_role === 'string' ? sessionRow.target_role : '',
      durationMinutes,
      status: status || 'in_progress',
      config: cfg,
      transcript: Array.isArray(sessionRow.transcript) ? sessionRow.transcript : [],
      startedAt: typeof sessionRow.started_at === 'string' ? sessionRow.started_at : null,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to resume interview session';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
