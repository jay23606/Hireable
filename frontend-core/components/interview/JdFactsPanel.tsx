'use client';

import React from 'react';
import { CheckCircle2, HelpCircle } from 'lucide-react';
import {
  countExtractedFacts,
  type ExtractedFact,
  type JdExtractionResult,
} from '@/lib/jd-extraction';

interface FactRowProps {
  label: string;
  fact: ExtractedFact<string | string[]>;
}

function formatFactValue(value: string | string[] | null): string {
  if (value === null) return 'Unknown';
  if (Array.isArray(value)) return value.join('; ');
  return value;
}

function FactRow({ label, fact }: FactRowProps) {
  const isKnown = fact.status === 'extracted' && fact.value !== null;
  return (
    <div
      data-testid={`jd-fact-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
      className="rounded-lg border border-stone-800 bg-stone-950/60 p-2.5 space-y-1"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-stone-400">{label}</span>
        {isKnown ? (
          <span className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
            <CheckCircle2 className="h-2.5 w-2.5" /> Extracted
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
            <HelpCircle className="h-2.5 w-2.5" /> Unknown
          </span>
        )}
      </div>
      <p className={`text-xs leading-relaxed ${isKnown ? 'text-stone-100' : 'italic text-stone-400'}`}>
        {formatFactValue(fact.value)}
      </p>
      {isKnown && fact.sourcePhrase ? (
        <p className="text-[10px] text-stone-400">
          Source: <span className="font-mono text-stone-300">&ldquo;{fact.sourcePhrase}&rdquo;</span>
        </p>
      ) : (
        <p className="text-[10px] text-stone-400">Source: Unknown (not stated in input)</p>
      )}
    </div>
  );
}

export function JdFactsPanel({
  facts,
  title = 'Extracted JD facts (10 fields)',
}: {
  facts: JdExtractionResult;
  title?: string;
}) {
  const counts = countExtractedFacts(facts);

  return (
    <div
      data-testid="jd-facts-panel"
      className="rounded-xl border border-stone-800 bg-stone-900/70 p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-stone-100">{title}</h3>
        <span className="font-mono text-[11px] text-stone-400">
          {counts.extracted}/{counts.total} extracted &middot; {counts.unknown} unknown
        </span>
      </div>
      <div className="grid gap-2.5 sm:grid-cols-2">
        <FactRow label="Role" fact={facts.role} />
        <FactRow label="Company" fact={facts.company} />
        <FactRow label="Company type" fact={facts.companyType} />
        <FactRow label="Seniority" fact={facts.seniority} />
        <FactRow label="Experience range" fact={facts.experienceRange} />
        <FactRow label="Location" fact={facts.location} />
        <FactRow label="Responsibilities" fact={facts.responsibilities} />
        <FactRow label="Essential requirements" fact={facts.essentialRequirements} />
        <FactRow label="Preferred requirements" fact={facts.preferredRequirements} />
        <FactRow label="Stated rounds" fact={facts.rounds} />
      </div>
    </div>
  );
}
