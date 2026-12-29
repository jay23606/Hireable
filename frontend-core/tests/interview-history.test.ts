import { describe, expect, it } from 'vitest';
import {
  isInterviewSessionCompleted,
  normalizeInterviewTranscript,
  parseInterviewRecord,
} from '@/lib/interview-history';

describe('interview history normalization', () => {
  it('recognizes persisted results even when a legacy status was not updated', () => {
    expect(isInterviewSessionCompleted({
      status: 'active',
      result: JSON.stringify({ interview_score: 82, summary: 'Strong fundamentals.' }),
    })).toBe(true);
  });

  it('never promotes an abandoned result to completed', () => {
    expect(isInterviewSessionCompleted({
      status: 'completed',
      completed_at: '2026-10-22T12:00:00.000Z',
      result: { interview_score: 48, is_abandoned: true, session_status: 'abandoned' },
    })).toBe(false);
  });

  it('parses stringified STT transcript arrays and normalizes speaker aliases', () => {
    const transcript = normalizeInterviewTranscript(JSON.stringify([
      { turn_id: 'q1', speaker: 'ai', text: 'Explain event loops.', timestamp_sec: 1_000 },
      { turn_id: 'a1', role: 'candidate', content: 'They schedule asynchronous work.', timestamp_sec: 1_018 },
    ]));

    expect(transcript).toEqual([
      { id: 'q1', speaker: 'interviewer', text: 'Explain event loops.', timestampSeconds: 1_000 },
      { id: 'a1', speaker: 'student', text: 'They schedule asynchronous work.', timestampSeconds: 1_018 },
    ]);
  });

  it('parses stringified interview result records', () => {
    expect(parseInterviewRecord('{"summary":"Clear explanation","finalScore":88}')).toEqual({
      summary: 'Clear explanation',
      finalScore: 88,
    });
  });

  it('preserves STT confidence, alternatives, correction, and disputed-fact provenance fields', () => {
    const transcript = normalizeInterviewTranscript([
      {
        turn_id: 'a2',
        speaker: 'student',
        text: 'Latency dropped to fifteen ms.',
        raw_stt_text: 'Latency dropped to fifteen ms.',
        corrected_text: 'Latency dropped to fifty ms.',
        stt_confidence: 0.62,
        stt_alternatives: [
          { text: 'Latency dropped to fifty ms.', confidence: 0.58 },
          { text: 'invalid confidence dropped', confidence: 2.0 },
        ],
        stt_provider: 'deepgram',
        correction: {
          original_text: 'Latency dropped to fifteen ms.',
          corrected_text: 'Latency dropped to fifty ms.',
          source: 'candidate_clarification',
          reason: 'Clarified fifty vs fifteen',
          verified: true,
        },
        disputed_facts: [
          {
            claim: 'Turn 2 numeric discrepancy',
            kind: 'number',
            raw_heard: 'fifteen ms',
            alternatives: ['fifty ms'],
            reason: 'Conflicting STT hypotheses',
            resolution: 'corrected',
          },
          { claim: 'Ignored unknown kind', kind: 'bogus', resolution: 'deferred' },
        ],
        marking_deferred: true,
        timestamp_sec: 12,
      },
      {
        id: 'a3',
        speaker: 'student',
        text: 'We also tuned [inaudible].',
        stt_confidence: -0.5,
        correction: {
          original_text: 'a',
          corrected_text: 'b',
          source: 'unknown_source',
        },
        inaudible: true,
        timestamp_sec: 20,
      },
    ]);

    expect(transcript[0]).toEqual({
      id: 'a2',
      speaker: 'student',
      text: 'Latency dropped to fifteen ms.',
      timestampSeconds: 12,
      rawSttText: 'Latency dropped to fifteen ms.',
      correctedText: 'Latency dropped to fifty ms.',
      sttConfidence: 0.62,
      sttAlternatives: [
        { text: 'Latency dropped to fifty ms.', confidence: 0.58 },
        { text: 'invalid confidence dropped' },
      ],
      sttProvider: 'deepgram',
      correction: {
        originalText: 'Latency dropped to fifteen ms.',
        correctedText: 'Latency dropped to fifty ms.',
        source: 'candidate_clarification',
        reason: 'Clarified fifty vs fifteen',
        verified: true,
      },
      disputedFacts: [
        {
          claim: 'Turn 2 numeric discrepancy',
          kind: 'number',
          rawHeard: 'fifteen ms',
          alternatives: ['fifty ms'],
          reason: 'Conflicting STT hypotheses',
          resolution: 'corrected',
        },
      ],
      markingDeferred: true,
    });

    expect(transcript[1]).toEqual({
      id: 'a3',
      speaker: 'student',
      text: 'We also tuned [inaudible].',
      timestampSeconds: 20,
      inaudible: true,
    });
  });
});
