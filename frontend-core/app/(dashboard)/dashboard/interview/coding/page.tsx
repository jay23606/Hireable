'use client';

import React, { Suspense, useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, Code2, Mic2 } from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';
import { CodingIDESkeleton } from '@/components/interview/coding-ide-skeleton';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { useAuthStore } from '@/stores/auth-store';
import { shouldAllowDirectCoding } from '@/lib/interview-config';
import { checkRound1Completed } from '@/lib/round-status';

const CodingIDE = dynamic(
  () => import('@/components/interview/coding-ide').then((mod) => mod.CodingIDE),
  {
    ssr: false,
    loading: () => <CodingIDESkeleton />,
  }
);

function CodingInterviewContent() {
  const user = useAuthStore((state) => state.user);
  const searchParams = useSearchParams();
  const queryDirect = searchParams.get('direct');
  const queryRoundMode = searchParams.get('roundMode') ?? searchParams.get('round');
  const queryJd = searchParams.get('jd') ?? undefined;
  const queryRole = searchParams.get('role') ?? undefined;

  const directAllowed = shouldAllowDirectCoding({
    directParam: queryDirect,
    roundFormat: queryRoundMode,
    jobDescription: queryJd,
  });

  const [isRound1Done, setIsRound1Done] = useState<boolean | null>(null);

  useEffect(() => {
    void checkRound1Completed(user?.id).then((done) => setIsRound1Done(done));
  }, [user?.id]);

  if (isRound1Done === null && !directAllowed) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <div className="animate-pulse font-mono text-xs text-stone-400">
          Checking interview status...
        </div>
      </div>
    );
  }

  if (!isRound1Done && !directAllowed) {
    const directHref = new URLSearchParams({ direct: '1', roundMode: 'coding_only' });
    if (queryRole) directHref.set('role', queryRole);
    return (
      <div className="mx-auto max-w-2xl pt-8 space-y-6">
        <div className="flex items-center justify-between">
          <Link href="/dashboard/interview">
            <Button variant="ghost" size="sm" className="text-xs text-stone-400 hover:bg-stone-800 hover:text-stone-200">
              <ArrowLeft className="mr-1.5 h-3.5 w-3.5" /> Back to interview studio
            </Button>
          </Link>
        </div>

        <Card className="border-stone-800 bg-[#28201E] shadow-2xl text-center">
          <CardContent className="flex flex-col items-center justify-center p-8 sm:p-12 space-y-5">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-[#D93829]/10 border border-[#D93829]/20 text-red-400">
              <Code2 className="h-8 w-8" />
            </div>
            <div className="space-y-2">
              <span className="font-mono text-xs font-bold uppercase tracking-widest text-orange-300">
                Choose Your Round Format
              </span>
              <h2 className="text-2xl font-bold text-stone-100">How would you like to practice?</h2>
              <p className="text-sm text-stone-400 max-w-md mx-auto leading-relaxed">
                We do not assume every role requires both a viva and a coding test. Start the coding IDE directly when your job description states a coding round, or pick a viva (with or without coding).
              </p>
            </div>
            <div className="pt-2 flex flex-col sm:flex-row flex-wrap justify-center gap-3">
              <Link href={`/dashboard/interview/coding?${directHref.toString()}`}>
                <Button className="bg-[#D93829] hover:bg-[#C22F21] text-white font-semibold px-6 py-2.5 rounded-xl shadow-lg">
                  <Code2 className="mr-2 h-4 w-4" /> Start Coding IDE Directly
                </Button>
              </Link>
              <Link href="/dashboard/interview?round=viva_only">
                <Button variant="outline" className="border-stone-700 text-stone-200 hover:bg-stone-800 rounded-xl">
                  <Mic2 className="mr-2 h-4 w-4" /> Viva Only (No Coding)
                </Button>
              </Link>
              <Link href="/dashboard/interview">
                <Button variant="ghost" className="text-stone-400 hover:text-stone-200 hover:bg-stone-800 rounded-xl">
                  Configure Interview
                </Button>
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6 pb-20">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-800/60 pb-3">
        <div className="flex items-center gap-2 rounded-full border border-stone-800 bg-stone-900/90 px-3.5 py-1.5 font-mono text-[11px] font-medium uppercase tracking-wider text-orange-400">
          <Code2 className="h-4 w-4 text-red-400" />{' '}
          {directAllowed && !isRound1Done
            ? 'Direct Coding Practice · DSA & Web Dev IDE'
            : 'Coding Assessment · DSA & Web Dev IDE'}
        </div>
        <div className="flex items-center gap-2 text-xs font-mono text-stone-400">
          <span>Curated DSA &amp; Web Development problem bank</span>
        </div>
      </div>

      <PageHeader
        title="Coding & problem solving"
        description="Write clean code, execute test cases, and compare your algorithm directly with the optimal benchmark."
      />

      <CodingIDE
        directAccess={directAllowed && !isRound1Done}
        roundMode={queryRoundMode ?? undefined}
        jobDescription={queryJd}
      />
    </div>
  );
}

export default function CodingInterviewPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-[50vh] items-center justify-center">
          <div className="animate-pulse font-mono text-xs text-stone-400">
            Loading coding studio...
          </div>
        </div>
      }
    >
      <CodingInterviewContent />
    </Suspense>
  );
}
