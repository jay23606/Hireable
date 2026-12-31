# Contributing to Hireable

## Keyless contributor quickstart (2-command test path)

You do not need Supabase, LLM, or LiveKit API keys to run job-matching checks and the mock-interview voice/text dry-run test suite.

```bash
# 1. Job matching & frontend unit tests (Vitest, keyless)
cd frontend-core && pnpm install && pnpm test tests/job-matching.test.ts

# 2. Mock-interview voice/text dry-run (pytest, keyless)
cd mock-interview && uv run pytest tests/test_text_dry_run.py
```

Copy `frontend-core/.env.example` to `frontend-core/.env.local` (leaving provider keys blank) only when you want to run `pnpm dev`. Features backed by Supabase, AI providers, or LiveKit stay unavailable or render explicit empty/error states until keys are configured. Never commit real keys or a filled `.env.local`.

### Full check suites

- **Frontend (`frontend-core/`):** `pnpm typecheck && pnpm lint && pnpm test` (`tsc --noEmit`, `next lint`, `vitest run`)
- **Mock Interview (`mock-interview/`):** `uv run pytest`
- **Dev server (`frontend-core/`):** `pnpm dev` (defaults to http://localhost:3000)

## Canonical vs legacy route and worker map

Next.js route groups — `(admin)`, `(dashboard)`, and `(student)` — do not add a URL segment. Edit canonical routes and workers unless you are specifically fixing a redirect or compatibility wrapper.

### Routes (`frontend-core/app/`)

| URL | Source file / folder | Status | Notes |
| --- | --- | --- | --- |
| `/` | `app/page.tsx` | Canonical | Landing / onboarding entry |
| `/auth`, `/auth/callback`, `/auth/reset-password` | `app/auth/` | Canonical | Combined auth flow, OAuth callback, password reset |
| `/signin`, `/login`, `/signup`, `/signout`, `/onboarding` | `app/signin/`, `app/login/`, `app/signup/`, `app/signout/`, `app/onboarding/` | Active alias / flow | Render `AuthCanvas`, sign-out handler, or onboarding directly |
| `/dashboard` | `app/(dashboard)/dashboard/page.tsx` | Canonical | Student dashboard overview (guest preview enabled) |
| `/dashboard/profile` | `app/(dashboard)/dashboard/profile/page.tsx` | Re-export | Re-exports `app/(dashboard)/profile/page.tsx` (`/profile`) |
| `/profile` | `app/(dashboard)/profile/page.tsx` | Canonical impl | Primary profile & evidence editor |
| `/dashboard/tracker` | `app/(dashboard)/dashboard/tracker/page.tsx` | Re-export | Re-exports `app/(dashboard)/tracker/page.tsx` (`/tracker`) |
| `/tracker` | `app/(dashboard)/tracker/page.tsx` | Canonical impl | Application Kanban tracker |
| `/dashboard/applications`, `/applications` | `app/(dashboard)/dashboard/applications/page.tsx`, `app/(student)/applications/page.tsx` | Legacy redirect | Redirects to `/dashboard/tracker` |
| `/dashboard/jobs`, `/dashboard/jobs/[id]` | `app/(dashboard)/dashboard/jobs/` | Canonical | Discovered jobs feed and job detail view |
| `/dashboard/job-matches` | `app/(dashboard)/dashboard/job-matches/page.tsx` | Legacy redirect | Redirects to `/dashboard/jobs` |
| `/jobs` | `app/(student)/jobs/page.tsx` | Alternate / legacy | Older standalone student jobs page; prefer `/dashboard/jobs` |
| `/dashboard/interview` | `app/(dashboard)/dashboard/interview/page.tsx` | Canonical | Round 1 setup & launch |
| `/dashboard/interview/coding` | `app/(dashboard)/dashboard/interview/coding/page.tsx` | Canonical | Round 2 coding IDE |
| `/dashboard/interview/session/[id]` | `app/(dashboard)/dashboard/interview/session/[id]/page.tsx` | Canonical | Active interview session |
| `/dashboard/interview/results/[id]` | `app/(dashboard)/dashboard/interview/results/[id]/page.tsx` | Canonical | Interview audit report & replay |
| `/dashboard/interview/result/[id]` | `app/(dashboard)/dashboard/interview/result/[id]/page.tsx` | Legacy redirect | Redirects to `/dashboard/interview/results/[id]` |
| `/dashboard/interview/history` | `app/(dashboard)/dashboard/interview/history/page.tsx` | Legacy redirect | Redirects to `/dashboard/interviews` |
| `/dashboard/interviews` | `app/(dashboard)/dashboard/interviews/page.tsx` | Canonical | Interview history list |
| `/interviews` | `app/(dashboard)/interviews/page.tsx` | Re-export | Re-exports `app/(dashboard)/dashboard/interviews/page.tsx` |
| `/interview`, `/interview/configure`, `/interview/history`, `/interview/session/[id]`, `/interview/results/[id]` | `app/(student)/interview/` | Legacy redirect | Redirects to the matching `/dashboard/interview*` route |
| `/dashboard/action-plan` | `app/(dashboard)/dashboard/action-plan/page.tsx` | Canonical | Action plan & checklist |
| `/action-plan` | `app/(dashboard)/action-plan/page.tsx` | Re-export | Re-exports `app/(dashboard)/dashboard/action-plan/page.tsx` |
| `/dashboard/review-details` | `app/(dashboard)/dashboard/review-details/page.tsx` | Canonical | Detailed readiness review |
| `/explain-it-twice` | `app/(dashboard)/explain-it-twice/page.tsx` | Active | Guest-previewable Explain It Twice flow |
| `/resources` | `app/(student)/resources/page.tsx` | Active | Student document upload page |
| `/admin-dashboard`, `/admin-jobs`, `/admin-interviews`, `/admin-students`, `/admin-students/[studentId]` | `app/(admin)/` | Canonical | Staff/faculty admin console |
| `/admin/dashboard`, `/admin/jobs`, `/admin/interviews` | `app/admin/` | Legacy redirect | Redirects to `/admin-dashboard`, `/admin-jobs`, `/admin-interviews` |
| `/api/...` | `app/api/` | Canonical | Next.js route handlers (not pages) |

### Services & workers

| Path | Status | Purpose |
| --- | --- | --- |
| `mock-interview/` | Canonical | Authoritative interview API, LiveKit worker (`livekit_worker.py`), scoring, and coding evaluator |
| `frontend-core/worker/` | Legacy prototype | Early standalone LiveKit prototype — do not add new features here |
| `profile-review-api/` | Canonical | Resume / LinkedIn / GitHub / readiness analysis API |
| `automation-and-job-discovery/` | Canonical | Job discovery CLI/pipeline & live-link checker (scheduled via `.github/workflows/automation-worker.yml`) |

When you add, rename, or deprecate a route or worker, update this table in the same pull request.

## Pull requests

- Keep each PR scoped to one issue and reference it (for example, `Closes #147` or `Refs #147`).
- Add or update targeted tests for behavior changes (`frontend-core/tests/`, `mock-interview/tests/`, `automation-and-job-discovery/tests/`).
- State in the PR description which checks you ran, or note clearly if you could not run them.
