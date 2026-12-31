'use client';

import React, { useRef, useState, useEffect, useMemo, useCallback } from 'react';
import {
  Play,
  Pause,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
  Search,
  Copy,
  Check,
  Bot,
  User,
  Radio,
  FileText,
  RefreshCw,
  AlertTriangle,
  Trash2,
  Loader2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import type { LiveKitTranscriptEntry } from '@/types';
import {
  buildTranscriptVtt,
  formatAudioTime,
  resolveTranscriptTimestampSeconds,
  type InterviewAudioStatus,
} from '@/lib/interview-recording';
import { toast } from 'sonner';

interface InterviewAuditPlayerProps {
  audioUrl?: string | null;
  captionsUrl?: string | null;
  audioStatus?: InterviewAudioStatus;
  isRefreshingAudio?: boolean;
  onRefreshAudio?: () => void | Promise<void>;
  isDeletingAudio?: boolean;
  onDeleteAudio?: () => void | Promise<void>;
  transcript: LiveKitTranscriptEntry[];
}

function formatTimestampBadge(timestamp: number, baseTimestamp?: number): string {
  return formatAudioTime(resolveTranscriptTimestampSeconds(timestamp, baseTimestamp));
}

export function InterviewAuditPlayer({
  audioUrl,
  captionsUrl,
  audioStatus = 'missing',
  isRefreshingAudio = false,
  onRefreshAudio,
  isDeletingAudio = false,
  onDeleteAudio,
  transcript,
}: InterviewAuditPlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackFailed, setPlaybackFailed] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [searchQuery, setSearchQuery] = useState('');
  const [hasCopied, setHasCopied] = useState(false);

  useEffect(() => {
    setPlaybackFailed(false);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
  }, [audioUrl]);

  const hasPlayableAudio = Boolean(audioUrl && !playbackFailed);
  const hasDeletableRecording = Boolean(
    onDeleteAudio && (hasPlayableAudio || (audioStatus !== 'missing' && audioStatus !== 'no_consent' && audioStatus !== 'text_mode')),
  );
  const showRefreshBanner =
    !hasPlayableAudio &&
    (playbackFailed || audioStatus === 'expired' || audioStatus === 'error' || audioStatus === 'upload_failed');

  const baseTimestamp = useMemo(() => {
    if (!transcript.length) return 0;
    const first = transcript[0].timestamp;
    return first > 100000 ? first : 0;
  }, [transcript]);

  const [generatedCaptionsUrl, setGeneratedCaptionsUrl] = useState<string | null>(null);
  useEffect(() => {
    if (captionsUrl || !hasPlayableAudio || transcript.length === 0) {
      setGeneratedCaptionsUrl(null);
      return;
    }
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      setGeneratedCaptionsUrl(null);
      return;
    }
    const vtt = buildTranscriptVtt(
      transcript.map((entry) => ({
        speaker: entry.speaker === 'interviewer' ? 'Interviewer' : 'Candidate',
        text: entry.text,
        seconds: resolveTranscriptTimestampSeconds(entry.timestamp, baseTimestamp),
      })),
    );
    if (!vtt) {
      setGeneratedCaptionsUrl(null);
      return;
    }
    const blobUrl = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
    setGeneratedCaptionsUrl(blobUrl);
    return () => {
      if (typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(blobUrl);
      }
    };
  }, [captionsUrl, hasPlayableAudio, transcript, baseTimestamp]);

  const effectiveCaptionsUrl = captionsUrl || generatedCaptionsUrl;

  const togglePlay = useCallback(() => {
    if (!audioRef.current) return;
    if (isPlaying) {
      audioRef.current.pause();
    } else {
      void audioRef.current.play().catch(() => {
        toast.error('Unable to play audio stream.');
      });
    }
  }, [isPlaying]);

  const seek = useCallback((timeInSeconds: number) => {
    if (!audioRef.current) return;
    const safeTarget = Math.max(0, timeInSeconds);
    audioRef.current.currentTime = duration > 0 ? Math.min(safeTarget, duration) : safeTarget;
    if (!isPlaying) {
      void audioRef.current.play().catch(() => undefined);
    }
  }, [duration, isPlaying]);

  const jump = useCallback((deltaSeconds: number) => {
    if (!audioRef.current) return;
    seek(audioRef.current.currentTime + deltaSeconds);
  }, [seek]);

  const changeSpeed = useCallback((rate: number) => {
    setPlaybackRate(rate);
    if (audioRef.current) {
      audioRef.current.playbackRate = rate;
    }
  }, []);

  const toggleMute = useCallback(() => {
    if (!audioRef.current) return;
    const next = !isMuted;
    setIsMuted(next);
    audioRef.current.muted = next;
  }, [isMuted]);

  const copyTranscript = useCallback(() => {
    const text = transcript
      .map((entry) => `[${formatTimestampBadge(entry.timestamp, baseTimestamp)}] ${entry.speaker === 'interviewer' ? 'Interviewer' : 'Candidate'}: ${entry.text}`)
      .join('\n\n');
    void navigator.clipboard.writeText(text);
    setHasCopied(true);
    toast.success('Transcript copied to clipboard');
    setTimeout(() => setHasCopied(false), 2000);
  }, [transcript, baseTimestamp]);

  const filteredTranscript = useMemo(() => {
    if (!searchQuery.trim()) return transcript;
    const q = searchQuery.toLowerCase();
    return transcript.filter((t) => t.text.toLowerCase().includes(q) || t.speaker.toLowerCase().includes(q));
  }, [transcript, searchQuery]);

  return (
    <Card className="rounded-2xl border border-stone-800 bg-stone-900 shadow-md shadow-black/40 overflow-hidden">
      <CardHeader className="border-b border-stone-800/80 pb-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <FileText className="h-4 w-4 text-red-400" />
              <CardTitle className="text-sm font-semibold text-stone-200">
                Auditable Session Recording &amp; Transcript
              </CardTitle>
            </div>
            <CardDescription className="text-xs text-stone-400">
              Complete playback archive and timestamped transcript synchronized for audit evaluation.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {hasDeletableRecording && (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isDeletingAudio}
                    className="border-red-900/50 bg-red-950/20 text-xs text-red-300 hover:bg-red-950/40 hover:text-red-200 h-8 gap-1.5"
                  >
                    {isDeletingAudio ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                    {isDeletingAudio ? 'Deleting...' : 'Delete recording'}
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent className="rounded-xl border border-stone-800 bg-[#28201E] text-stone-200 shadow-lg shadow-black/50">
                  <AlertDialogHeader>
                    <AlertDialogTitle className="text-base font-bold text-stone-100">
                      Delete saved interview recording?
                    </AlertDialogTitle>
                    <AlertDialogDescription className="text-xs text-stone-400">
                      This permanently deletes the uploaded audio file and clears its playback link.
                      Your interview transcript and scores remain available.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel className="border-stone-800 bg-stone-900 text-stone-300 hover:bg-stone-800">
                      Cancel
                    </AlertDialogCancel>
                    <AlertDialogAction
                      disabled={isDeletingAudio}
                      onClick={() => void onDeleteAudio?.()}
                      className="bg-[#D93829] text-xs font-semibold text-white hover:bg-[#C22F21] disabled:opacity-50"
                    >
                      Delete permanently
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={copyTranscript}
              disabled={transcript.length === 0}
              className="border-stone-800 bg-stone-900 text-xs text-stone-300 hover:bg-stone-800 h-8 gap-1.5"
            >
              {hasCopied ? <Check className="h-3.5 w-3.5 text-orange-400" /> : <Copy className="h-3.5 w-3.5" />}
              {hasCopied ? 'Copied' : 'Copy transcript'}
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="p-5 md:p-6 space-y-6">
        {/* Audio Player Controls */}
        {hasPlayableAudio ? (
          <div className="rounded-xl border border-stone-800 bg-stone-900/80 p-4 space-y-3">
            <audio
              ref={audioRef}
              src={audioUrl ?? undefined}
              onPlay={() => setIsPlaying(true)}
              onPause={() => setIsPlaying(false)}
              onTimeUpdate={() => {
                if (audioRef.current) setCurrentTime(audioRef.current.currentTime);
              }}
              onLoadedMetadata={() => {
                if (audioRef.current) setDuration(audioRef.current.duration);
              }}
              onError={() => {
                setIsPlaying(false);
                setPlaybackFailed(true);
              }}
              onEnded={() => setIsPlaying(false)}
            >
              {effectiveCaptionsUrl ? (
                <track
                  kind="captions"
                  src={effectiveCaptionsUrl}
                  srcLang="en"
                  label="English captions"
                  default
                />
              ) : null}
            </audio>

            {/* Scrubber Progress Bar */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-mono text-stone-400">
                <span>{formatAudioTime(currentTime)}</span>
                <span>{formatAudioTime(duration)}</span>
              </div>
              <input
                type="range"
                min={0}
                max={duration || 100}
                step={0.1}
                value={currentTime}
                aria-label="Seek recording"
                aria-valuetext={formatAudioTime(currentTime)}
                onChange={(e) => seek(parseFloat(e.target.value))}
                className="w-full h-1.5 bg-stone-800 rounded-lg appearance-none cursor-pointer accent-[#D93829]"
              />
            </div>

            {/* Playback Button Controls */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => jump(-5)}
                  className="h-8 w-8 rounded-lg border-stone-800 bg-stone-900 text-stone-300 hover:bg-stone-800"
                  aria-label="Rewind 5 seconds"
                  title="Rewind 5s"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
                <Button
                  onClick={togglePlay}
                  className="h-9 px-4 rounded-lg bg-[#D93829] hover:bg-[#C22F21] text-white font-semibold text-xs gap-1.5 shadow-md"
                >
                  {isPlaying ? (
                    <>
                      <Pause className="h-3.5 w-3.5" /> Pause
                    </>
                  ) : (
                    <>
                      <Play className="h-3.5 w-3.5 fill-current" /> Play audio
                    </>
                  )}
                </Button>
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => jump(5)}
                  className="h-8 w-8 rounded-lg border-stone-800 bg-stone-900 text-stone-300 hover:bg-stone-800"
                  aria-label="Forward 5 seconds"
                  title="Forward 5s"
                >
                  <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              </div>

              {/* Speed Controls */}
              <div
                role="group"
                aria-label="Playback speed"
                className="flex items-center gap-1 bg-stone-950 p-1 rounded-lg border border-stone-800"
              >
                {([1, 1.25, 1.5, 2] as const).map((rate) => (
                  <button
                    key={rate}
                    type="button"
                    onClick={() => changeSpeed(rate)}
                    className={`px-2 py-0.5 rounded text-[10px] font-mono font-medium transition-colors ${
                      playbackRate === rate
                        ? 'bg-[#D93829] text-white'
                        : 'text-stone-400 hover:text-stone-200'
                    }`}
                  >
                    {rate}x
                  </button>
                ))}
              </div>

              {/* Volume */}
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={toggleMute}
                  aria-label={isMuted || volume === 0 ? 'Unmute audio' : 'Mute audio'}
                  className="h-8 w-8 text-stone-400 hover:text-stone-200"
                >
                  {isMuted || volume === 0 ? <VolumeX className="h-4 w-4" aria-hidden="true" /> : <Volume2 className="h-4 w-4" aria-hidden="true" />}
                </Button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={isMuted ? 0 : volume}
                  aria-label="Audio volume"
                  aria-valuetext={`${Math.round((isMuted ? 0 : volume) * 100)}%`}
                  onChange={(e) => {
                    const next = parseFloat(e.target.value);
                    setVolume(next);
                    if (audioRef.current) {
                      audioRef.current.volume = next;
                      audioRef.current.muted = false;
                    }
                    setIsMuted(false);
                  }}
                  className="w-16 h-1 bg-stone-800 rounded appearance-none cursor-pointer accent-[#D93829]"
                />
              </div>
            </div>
          </div>
        ) : showRefreshBanner ? (
          <div
            role="alert"
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-amber-900/50 bg-amber-950/30 p-3.5 text-xs text-amber-200"
          >
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0" />
              <span>
                {audioStatus === 'upload_failed'
                  ? 'Audio recording upload failed for this session. Your transcript remains available below.'
                  : audioStatus === 'error'
                  ? 'Unable to load temporary audio playback link. Your transcript remains available below.'
                  : 'Audio playback link expired or could not be loaded. Refresh to generate a new 15-minute link.'}
              </span>
            </div>
            {onRefreshAudio && audioStatus !== 'upload_failed' && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void onRefreshAudio()}
                disabled={isRefreshingAudio}
                className="shrink-0 border-amber-800/70 bg-stone-950/60 text-xs text-amber-200 hover:bg-amber-950/60 h-8 gap-1.5"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isRefreshingAudio ? 'animate-spin' : ''}`} />
                {isRefreshingAudio ? 'Refreshing...' : 'Refresh audio link'}
              </Button>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-2.5 rounded-xl border border-stone-800 bg-stone-900/40 p-3.5 text-xs text-stone-400">
            <Radio className="h-4 w-4 text-stone-400 shrink-0" />
            <span>
              {audioStatus === 'no_consent'
                ? 'Audio recording was not saved because recording consent was declined or withdrawn. Verified chronological transcript is preserved below.'
                : audioStatus === 'text_mode'
                ? 'Voice audio recording was not captured because this session ran in text or coding mode. Verified chronological transcript is preserved below.'
                : 'Voice audio recording was not captured for this session. Verified chronological transcript is preserved below.'}
            </span>
          </div>
        )}

        {/* Filter Input */}
        <div className="relative">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-stone-400" />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search transcript by keywords, concepts, or speaker..."
            className="pl-9 bg-stone-900 border-stone-800 text-xs text-stone-200 placeholder:text-stone-400"
          />
        </div>

        {/* Timestamped Transcript Stream */}
        <div className="space-y-3 max-h-[460px] overflow-y-auto pr-1">
          {filteredTranscript.length === 0 ? (
            <div className="rounded-xl border border-dashed border-stone-800 p-8 text-center text-xs text-stone-400">
              {transcript.length === 0
                ? 'No transcript events recorded for this session.'
                : 'No transcript entries match your search query.'}
            </div>
          ) : (
            filteredTranscript.map((entry, index) => {
              const isInterviewer = entry.speaker === 'interviewer';
              const timeDisplay = formatTimestampBadge(entry.timestamp, baseTimestamp);
              const timeSeconds = resolveTranscriptTimestampSeconds(entry.timestamp, baseTimestamp);

              return (
                <div
                  key={entry.id || index}
                  className={`flex gap-3 rounded-xl border p-3.5 transition-colors ${
                    isInterviewer
                      ? 'border-stone-800/90 bg-stone-900/60'
                      : 'border-stone-800/60 bg-[#1c1615]/70'
                  }`}
                >
                  <div className="shrink-0 pt-0.5">
                    <span
                      className={`grid h-7 w-7 place-items-center rounded-lg border text-xs ${
                        isInterviewer
                          ? 'border-red-900/40 bg-red-950/40 text-red-400'
                          : 'border-orange-900/40 bg-orange-950/40 text-orange-400'
                      }`}
                    >
                      {isInterviewer ? <Bot className="h-3.5 w-3.5" /> : <User className="h-3.5 w-3.5" />}
                    </span>
                  </div>

                  <div className="flex-1 space-y-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-xs text-stone-200">
                          {isInterviewer ? 'Interviewer (AI)' : 'Candidate (You)'}
                        </span>
                        <Badge
                          variant="outline"
                          className="font-mono text-[10px] border-stone-800 bg-stone-950 text-stone-400 px-1.5 py-0"
                        >
                          {entry.final === false ? 'interim' : 'final'}
                        </Badge>
                      </div>

                      {hasPlayableAudio && (
                        <button
                          type="button"
                          onClick={() => seek(timeSeconds)}
                          className="inline-flex items-center gap-1 font-mono text-[10px] text-stone-400 hover:text-stone-300 transition-colors"
                          title="Click to jump audio here"
                        >
                          <Play className="h-2.5 w-2.5" />
                          [{timeDisplay}]
                        </button>
                      )}
                      {!hasPlayableAudio && (
                        <span className="font-mono text-[10px] text-stone-400">
                          [{timeDisplay}]
                        </span>
                      )}
                    </div>

                    <p className="text-xs leading-relaxed text-stone-300 whitespace-pre-wrap">
                      {entry.text}
                    </p>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </CardContent>
    </Card>
  );
}
