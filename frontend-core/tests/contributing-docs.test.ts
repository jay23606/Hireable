import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(__dirname, '../..');
const contributingPath = path.join(repoRoot, 'CONTRIBUTING.md');
const contributing = readFileSync(contributingPath, 'utf8');

describe('Issue #147: CONTRIBUTING.md quickstart and canonical route map', () => {
  it('documents the 2-command keyless test path for jobs and voice dry-run', () => {
    expect(contributing).toContain('pnpm test tests/job-matching.test.ts');
    expect(contributing).toContain('uv run pytest tests/test_text_dry_run.py');
    expect(existsSync(path.join(repoRoot, 'frontend-core/tests/job-matching.test.ts'))).toBe(true);
    expect(existsSync(path.join(repoRoot, 'mock-interview/tests/test_text_dry_run.py'))).toBe(true);
  });

  it('maps canonical vs legacy routes and workers that actually exist on disk', () => {
    const requiredPaths = [
      'frontend-core/app/(admin)/admin-dashboard/page.tsx',
      'frontend-core/app/admin/dashboard/page.tsx',
      'frontend-core/app/(dashboard)/dashboard/jobs/page.tsx',
      'frontend-core/app/(student)/jobs/page.tsx',
      'frontend-core/app/(dashboard)/dashboard/tracker/page.tsx',
      'frontend-core/app/(dashboard)/tracker/page.tsx',
      'frontend-core/app/(dashboard)/dashboard/profile/page.tsx',
      'frontend-core/app/(dashboard)/profile/page.tsx',
      'frontend-core/app/(dashboard)/dashboard/interview/results/[id]/page.tsx',
      'frontend-core/app/(dashboard)/dashboard/interview/result/[id]/page.tsx',
      'frontend-core/app/(student)/interview/page.tsx',
      'frontend-core/worker',
      'mock-interview',
    ];

    for (const relPath of requiredPaths) {
      expect(existsSync(path.join(repoRoot, relPath)), `missing ${relPath}`).toBe(true);
    }

    expect(contributing).toContain('frontend-core/worker/');
    expect(contributing).toContain('mock-interview/');
    expect(contributing).toContain('/admin-dashboard');
    expect(contributing).toContain('/dashboard/jobs');
    expect(contributing).toContain('Legacy redirect');
  });
});
