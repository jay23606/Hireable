import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { NextRequest } from 'next/server';

import {
  formatAudioDeviceError,
  useLiveKitInterview,
} from '@/hooks/use-livekit-interview';
import { useInterviewRecorder } from '@/hooks/useInterviewRecorder';
import { BrowserSpeechRecognizer } from '@/lib/voice-speech-engine';

describe('formatAudioDeviceError (H-090 / #109)', () => {
  it('returns actionable recovery guidance for permission, missing, busy, and overconstrained errors', () => {
    const denied = new Error('denied');
    denied.name = 'NotAllowedError';
    expect(formatAudioDeviceError(denied)).toContain('permission denied');
    expect(formatAudioDeviceError('not-allowed')).toContain('Retry microphone');

    const missing = new Error('missing');
    missing.name = 'NotFoundError';
    expect(formatAudioDeviceError(missing)).toContain('No microphone detected');

    const busy = new Error('busy');
    busy.name = 'NotReadableError';
    expect(formatAudioDeviceError(busy)).toContain('in use by another app');

    const constrained = new Error('constrained');
    constrained.name = 'OverconstrainedError';
    expect(formatAudioDeviceError(constrained)).toContain('different microphone');
  });
});

describe('BrowserSpeechRecognizer start/stop lifecycle (H-090 / #109)', () => {
  const windowRecord = window as unknown as Record<string, unknown>;
  const originalRecognition = windowRecord.SpeechRecognition;

  afterEach(() => {
    windowRecord.SpeechRecognition = originalRecognition;
  });

  it('returns false on synchronous not-allowed error and calls abort() on stop()', () => {
    let abortSpy = vi.fn();
    let stopSpy = vi.fn();
    let startBehavior: 'sync-error' | 'throw' = 'sync-error';

    class MockRecognition {
      public continuous = false;
      public interimResults = false;
      public maxAlternatives = 1;
      public lang = '';
      public onresult: ((event: unknown) => void) | null = null;
      public onerror: ((event: { error: string }) => void) | null = null;
      public onend: (() => void) | null = null;
      public abort = abortSpy;
      public stop = stopSpy;
      public start = vi.fn(() => {
        if (startBehavior === 'sync-error') {
          this.onerror?.({ error: 'not-allowed' });
          return;
        }
        const err = new Error('Permission denied');
        err.name = 'NotAllowedError';
        throw err;
      });
    }

    windowRecord.SpeechRecognition = MockRecognition;

    const onError = vi.fn();
    const recognizer = new BrowserSpeechRecognizer();
    expect(recognizer.start(vi.fn(), onError)).toBe(false);
    expect(onError).toHaveBeenCalledWith('not-allowed');

    recognizer.stop();
    expect(abortSpy).toHaveBeenCalledTimes(1);
    expect(stopSpy).not.toHaveBeenCalled();

    startBehavior = 'throw';
    abortSpy = vi.fn();
    stopSpy = vi.fn();
    const onError2 = vi.fn();
    const recognizer2 = new BrowserSpeechRecognizer();
    expect(recognizer2.start(vi.fn(), onError2)).toBe(false);
    expect(onError2).toHaveBeenCalledWith('not-allowed');
  });
});

describe('useInterviewRecorder shared stream & leak prevention (H-090 / #109)', () => {
  const originalMediaDevices = navigator.mediaDevices;
  const originalMediaRecorder = globalThis.MediaRecorder;

  afterEach(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: originalMediaDevices,
    });
    globalThis.MediaRecorder = originalMediaRecorder;
  });

  it('reuses external LiveKit stream without dual getUserMedia or stopping the shared track', async () => {
    const getUserMediaSpy = vi.fn();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: getUserMediaSpy },
    });

    const stopTrackSpy = vi.fn();
    const sharedTrack = {
      id: 'track-1',
      readyState: 'live',
      enabled: true,
      stop: stopTrackSpy,
    } as unknown as MediaStreamTrack;
    const sharedStream = {
      getAudioTracks: () => [sharedTrack],
      getTracks: () => [sharedTrack],
    } as unknown as MediaStream;

    class MockMediaRecorder {
      public state: RecordingState = 'inactive';
      public mimeType = 'audio/webm';
      static isTypeSupported = () => true;
      public addEventListener = vi.fn();
      public start = vi.fn(() => {
        this.state = 'recording';
      });
      public stop = vi.fn(() => {
        this.state = 'inactive';
      });
    }
    globalThis.MediaRecorder = MockMediaRecorder as unknown as typeof MediaRecorder;

    const { result, unmount } = renderHook(() =>
      useInterviewRecorder({
        interviewId: 'intv_shared',
        userId: 'user-1',
        getExternalStream: () => sharedStream,
      })
    );

    await act(async () => {
      await result.current.startRecording();
    });

    expect(getUserMediaSpy).not.toHaveBeenCalled();
    act(() => {
      result.current.setCaptureEnabled(false);
    });
    expect(sharedTrack.enabled).toBe(true);

    unmount();
    expect(stopTrackSpy).not.toHaveBeenCalled();
  });

  it('stops a pending getUserMedia stream immediately if unmounted before resolve', async () => {
    const stopTrackSpy = vi.fn();
    const ownedTrack = {
      id: 'owned-1',
      readyState: 'live',
      enabled: true,
      stop: stopTrackSpy,
    } as unknown as MediaStreamTrack;
    const ownedStream = {
      getAudioTracks: () => [ownedTrack],
      getTracks: () => [ownedTrack],
    } as unknown as MediaStream;

    let resolveStream!: (stream: MediaStream) => void;
    const pendingPromise = new Promise<MediaStream>((resolve) => {
      resolveStream = resolve;
    });

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(() => pendingPromise) },
    });

    class MockMediaRecorder {
      public state: RecordingState = 'inactive';
      public mimeType = 'audio/webm';
      static isTypeSupported = () => true;
      public addEventListener = vi.fn();
      public start = vi.fn();
      public stop = vi.fn();
    }
    globalThis.MediaRecorder = MockMediaRecorder as unknown as typeof MediaRecorder;

    const { result, unmount } = renderHook(() =>
      useInterviewRecorder({
        interviewId: 'intv_leak',
        userId: 'user-1',
      })
    );

    let startTask!: Promise<void>;
    act(() => {
      startTask = result.current.startRecording();
    });
    unmount();

    await act(async () => {
      resolveStream(ownedStream);
      await startTask;
    });

    expect(stopTrackSpy).toHaveBeenCalledTimes(1);
  });
});

describe('useLiveKitInterview device discovery and permission recovery (H-090 / #109)', () => {
  const originalMediaDevices = navigator.mediaDevices;

  afterEach(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: originalMediaDevices,
    });
  });

  it('enumerates audio devices and surfaces actionable permission denial on toggleMicrophone', async () => {
    const denied = new Error('Permission denied');
    denied.name = 'NotAllowedError';
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        enumerateDevices: vi.fn(async () => [
          { deviceId: 'mic-1', label: '', kind: 'audioinput' },
          { deviceId: 'spk-1', label: 'Studio Headphones', kind: 'audiooutput' },
        ]),
        getUserMedia: vi.fn(async () => {
          throw denied;
        }),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    const onError = vi.fn();
    const { result } = renderHook(() => useLiveKitInterview({ onError }));

    await act(async () => {
      await result.current.refreshAudioDevices();
    });
    expect(result.current.audioInputDevices).toEqual([
      { deviceId: 'mic-1', label: 'Microphone 1', kind: 'audioinput' },
    ]);
    expect(result.current.audioOutputDevices).toEqual([
      { deviceId: 'spk-1', label: 'Studio Headphones', kind: 'audiooutput' },
    ]);

    // Turn mic off first so next toggle requests permission via getUserMedia
    await act(async () => {
      await result.current.toggleMicrophone();
    });
    expect(result.current.isMicrophoneEnabled).toBe(false);

    await act(async () => {
      await result.current.toggleMicrophone();
    });
    expect(result.current.isMicrophoneEnabled).toBe(false);
    expect(result.current.microphoneError).toContain('permission denied');
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'MIC_ACCESS_FAILED' })
    );
  });
});

describe('POST /api/interview/transcribe error statuses (H-090 / #109)', () => {
  const envBackup = { ...process.env };
  const fetchBackup = globalThis.fetch;

  beforeEach(() => {
    delete process.env.GROQ_API_KEY;
    delete process.env.DEEPGRAM_API_KEY;
    delete process.env.OPENAI_API_KEY;
  });

  afterEach(() => {
    process.env = { ...envBackup };
    globalThis.fetch = fetchBackup;
  });

  function makeAudioRequest(): NextRequest {
    const formData = new FormData();
    formData.append('audio', new Blob(['fake'], { type: 'audio/webm' }), 'sample.webm');
    return { formData: async () => formData } as unknown as NextRequest;
  }

  it('returns 503 when no server STT keys are configured', async () => {
    const { POST } = await import('@/app/api/interview/transcribe/route');
    const resp = await POST(makeAudioRequest());
    expect(resp.status).toBe(503);
    const body = (await resp.json()) as { success: boolean; code: string; error: string };
    expect(body.success).toBe(false);
    expect(body.code).toBe('STT_UNAVAILABLE');
    expect(body.error).toContain('no STT provider keys');
  });

  it('returns 502 on upstream provider failure and 422 on silent audio', async () => {
    const { POST } = await import('@/app/api/interview/transcribe/route');
    process.env.GROQ_API_KEY = 'gsk_test';

    globalThis.fetch = vi.fn(async () => new Response('upstream error', { status: 500 })) as unknown as typeof fetch;
    const failedResp = await POST(makeAudioRequest());
    expect(failedResp.status).toBe(502);
    expect(((await failedResp.json()) as { code: string }).code).toBe('STT_PROVIDER_ERROR');

    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ text: '   ' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    ) as unknown as typeof fetch;
    const silentResp = await POST(makeAudioRequest());
    expect(silentResp.status).toBe(422);
    expect(((await silentResp.json()) as { code: string }).code).toBe('EMPTY_AUDIO');
  });
});
