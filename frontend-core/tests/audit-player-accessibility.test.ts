import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { InterviewAuditPlayer } from '@/components/interview/interview-audit-player';
import {
  buildTranscriptVtt,
  formatAudioTime,
  resolveAbsentAudioStatus,
  resolveTranscriptTimestampSeconds,
} from '@/lib/interview-recording';

afterEach(cleanup);

describe('Issues #119/#130: recording time & captions helpers', () => {
  it('formats durations at or beyond 3600s with hours', () => {
    expect(formatAudioTime(0)).toBe('00:00');
    expect(formatAudioTime(125)).toBe('02:05');
    expect(formatAudioTime(3600)).toBe('1:00:00');
    expect(formatAudioTime(3665)).toBe('1:01:05');
  });

  it('resolves relative offsets >= 3600s and epoch ms timestamps explicitly', () => {
    expect(resolveTranscriptTimestampSeconds(3665, 0)).toBe(3665);
    expect(resolveTranscriptTimestampSeconds(1_700_000_065_000, 1_700_000_000_000)).toBe(65);
  });

  it('distinguishes declined consent, upload failure, text mode, and missing audio', () => {
    expect(resolveAbsentAudioStatus({ recording_consent: 'declined' }, {})).toBe('no_consent');
    expect(resolveAbsentAudioStatus({}, { recording_consent: false })).toBe('no_consent');
    expect(resolveAbsentAudioStatus({}, { audio_upload_status: 'upload_failed' })).toBe('upload_failed');
    expect(resolveAbsentAudioStatus({ mode: 'text' }, {})).toBe('text_mode');
    expect(resolveAbsentAudioStatus({}, {})).toBe('missing');
  });

  it('builds a valid WebVTT captions payload from timestamped transcript cues', () => {
    const vtt = buildTranscriptVtt([
      { speaker: 'Interviewer', text: 'Tell me about your API.', seconds: 0 },
      { speaker: 'Candidate', text: 'I added idempotency keys.', seconds: 12 },
    ]);
    expect(vtt).toContain('WEBVTT');
    expect(vtt).toContain('00:00:00.000 --> 00:00:12.000');
    expect(vtt).toContain('Interviewer: Tell me about your API.');
    expect(vtt).toContain('Candidate: I added idempotency keys.');
    expect(buildTranscriptVtt([])).toBeNull();
  });
});

describe('Issues #119/#130: InterviewAuditPlayer component', () => {
  it('renders accessible labels and captions track when audio is playable', () => {
    render(
      React.createElement(InterviewAuditPlayer, {
        audioUrl: 'https://example.supabase.co/storage/v1/object/sign/interview_recordings/u/r.webm?token=t',
        captionsUrl: 'https://example.com/captions.vtt',
        audioStatus: 'available',
        transcript: [
          { id: 't1', speaker: 'student', text: 'Long interview note.', timestamp: 3665, final: true },
        ],
      }),
    );

    expect(screen.getByLabelText('Seek recording')).toHaveAttribute('aria-valuetext', '00:00');
    expect(screen.getByRole('button', { name: 'Rewind 5 seconds' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Forward 5 seconds' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mute audio' })).toBeInTheDocument();
    expect(screen.getByLabelText('Audio volume')).toBeInTheDocument();
    expect(screen.getByText('[1:01:05]')).toBeInTheDocument();

    const track = document.querySelector('audio track[kind="captions"]');
    expect(track).not.toBeNull();
    expect(track).toHaveAttribute('src', 'https://example.com/captions.vtt');
  });

  it('shows exact absent-recording reasons instead of a single generic message', () => {
    const { rerender } = render(
      React.createElement(InterviewAuditPlayer, {
        audioUrl: null,
        audioStatus: 'no_consent',
        transcript: [],
      }),
    );
    expect(screen.getByText(/consent was declined or withdrawn/i)).toBeInTheDocument();

    rerender(
      React.createElement(InterviewAuditPlayer, {
        audioUrl: null,
        audioStatus: 'upload_failed',
        onRefreshAudio: vi.fn(),
        transcript: [],
      }),
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/upload failed/i);
    expect(screen.queryByRole('button', { name: /Refresh audio link/i })).not.toBeInTheDocument();

    rerender(
      React.createElement(InterviewAuditPlayer, {
        audioUrl: null,
        audioStatus: 'text_mode',
        transcript: [],
      }),
    );
    expect(screen.getByText(/text or coding mode/i)).toBeInTheDocument();
  });
});
