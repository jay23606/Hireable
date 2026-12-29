'use client';

import {
  AlertCircle,
  Ban,
  CheckCircle2,
  Clock,
  Loader2,
  MinusCircle,
} from 'lucide-react';
import {
  ANALYSIS_PILLAR_KEYS,
  ANALYSIS_PILLAR_LABELS,
  type AnalysisPillarState,
  type AnalysisPillarsMap,
  type AnalysisStageKey,
} from '@/lib/profile-analysis-stream';

interface AnalysisProgressPanelProps {
  stage: AnalysisStageKey | null;
  message: string | null;
  pillars: AnalysisPillarsMap;
  isAnalyzing: boolean;
  onCancel?: () => void;
}

const STAGE_LABELS: Record<AnalysisStageKey, string> = {
  preparing: 'Preparing evidence',
  analyzing: 'Checking pillars in parallel',
  persisting: 'Saving updated scores',
  complete: 'Analysis complete',
  cancelled: 'Analysis cancelled',
  error: 'Analysis failed',
};

const PILLAR_STATUS_LABELS: Record<AnalysisPillarState['status'], string> = {
  idle: 'Waiting',
  queued: 'Queued',
  running: 'Checking',
  completed: 'Done',
  skipped: 'Skipped',
  error: 'Failed',
  cancelled: 'Cancelled',
};

function statusBadgeClasses(status: AnalysisPillarState['status']): string {
  switch (status) {
    case 'completed':
      return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300';
    case 'running':
      return 'border-orange-500/30 bg-orange-500/10 text-orange-300';
    case 'error':
      return 'border-rose-500/30 bg-rose-500/10 text-rose-300';
    case 'cancelled':
      return 'border-amber-500/30 bg-amber-500/10 text-amber-300';
    case 'skipped':
    case 'queued':
    case 'idle':
      return 'border-stone-700 bg-stone-900 text-stone-400';
  }
}

function renderStatusIcon(status: AnalysisPillarState['status']) {
  switch (status) {
    case 'completed':
      return <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />;
    case 'running':
      return <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-400" aria-hidden="true" />;
    case 'error':
      return <AlertCircle className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />;
    case 'cancelled':
      return <Ban className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />;
    case 'skipped':
      return <MinusCircle className="h-3.5 w-3.5 text-stone-500" aria-hidden="true" />;
    case 'queued':
    case 'idle':
      return <Clock className="h-3.5 w-3.5 text-stone-500" aria-hidden="true" />;
  }
}

export function AnalysisProgressPanel({
  stage,
  message,
  pillars,
  isAnalyzing,
  onCancel,
}: AnalysisProgressPanelProps) {
  const stageLabel = stage ? STAGE_LABELS[stage] : 'Checking profile';
  const hasErrors = ANALYSIS_PILLAR_KEYS.some((key) => pillars[key].status === 'error');
  const displayTitle = stage === 'complete' && hasErrors
    ? 'Analysis complete with issues'
    : stageLabel;

  return (
    <div
      className="mt-5 rounded-xl border border-stone-800 bg-stone-950/90 p-4"
      role="status"
      aria-live="polite"
      aria-label={displayTitle}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs font-semibold text-stone-100">
            {isAnalyzing ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-orange-500" aria-hidden="true" />
            ) : stage === 'error' || hasErrors ? (
              <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" aria-hidden="true" />
            ) : stage === 'cancelled' ? (
              <Ban className="h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
            )}
            <span>{displayTitle}</span>
          </div>
          {message && (
            <p className="mt-1 text-xs text-stone-400">{message}</p>
          )}
        </div>
        {isAnalyzing && onCancel && (
          <button
            type="button"
            onClick={onCancel}
            aria-label="Cancel profile analysis"
            className="inline-flex items-center gap-1.5 rounded-lg border border-stone-700 bg-stone-900 px-3 py-1.5 text-xs font-medium text-stone-200 transition-colors hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-200"
          >
            <Ban className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Cancel</span>
          </button>
        )}
      </div>

      <ul className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {ANALYSIS_PILLAR_KEYS.map((key) => {
          const item = pillars[key];
          const label = ANALYSIS_PILLAR_LABELS[key];
          const detail = item.error ?? item.message;
          return (
            <li
              key={key}
              className="rounded-lg border border-stone-800/80 bg-stone-900/70 px-3 py-2.5"
              data-pillar={key}
              data-status={item.status}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-stone-200">{label}</span>
                <span className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${statusBadgeClasses(item.status)}`}>
                  {renderStatusIcon(item.status)}
                  <span>{PILLAR_STATUS_LABELS[item.status]}</span>
                </span>
              </div>
              <div className="mt-1.5 flex items-baseline justify-between gap-2">
                <span className="font-mono text-xs text-stone-100">
                  {item.score !== null ? `${Math.round(item.score)}/100` : item.status === 'running' ? 'Pending…' : '—'}
                </span>
                {item.durationMs !== null && (
                  <span className="font-mono text-[10px] text-stone-500">
                    {Math.round(item.durationMs)} ms
                  </span>
                )}
              </div>
              {detail && (
                <p
                  className={`mt-1 text-[11px] leading-snug ${item.status === 'error' ? 'text-rose-300' : 'text-stone-400'}`}
                >
                  {detail}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
