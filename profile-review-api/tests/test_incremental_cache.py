import copy
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch

import pymupdf
from fastapi.testclient import TestClient
from github import Github, GithubException, RateLimitExceededException, UnknownObjectException
from pytest import MonkeyPatch

import github_service
import main
from main import app

client = TestClient(app)


class _TrackedCommitRepo:
    def __init__(
        self,
        owner: str,
        name: str,
        *,
        head_sha: str,
        pushed_at: datetime,
        has_tests: bool = False,
        etag: str | None = None,
    ) -> None:
        self.owner = owner
        self.name = name
        self.full_name = f"{owner}/{name}"
        self.description = f"Repo {name}"
        self.language = "Python"
        self.stargazers_count = 4
        self.forks_count = 1
        self.fork = False
        self.default_branch = "main"
        self.pushed_at = pushed_at
        self.updated_at = pushed_at
        self.etag = etag
        self._head_sha = head_sha
        self._has_tests = has_tests
        self.calls: list[str] = []

    def get_readme(self) -> SimpleNamespace:
        self.calls.append("get_readme")
        return SimpleNamespace(
            decoded_content=b"# Demo\n## Setup\nRun `uv run pytest`.\n"
        )

    def get_contents(self, path: str) -> list[SimpleNamespace] | SimpleNamespace:
        self.calls.append(f"get_contents:{path}")
        if path == "":
            items = [
                SimpleNamespace(type="dir", name="src", sha="src-sha", size=0),
                SimpleNamespace(type="file", name="pyproject.toml", sha="py-sha", size=120),
            ]
            if self._has_tests:
                items.append(SimpleNamespace(type="dir", name="tests", sha="tests-sha", size=0))
            return items
        if path == "src":
            return [SimpleNamespace(type="file", name="app.py", sha="app-sha", size=80)]
        return SimpleNamespace(decoded_content=b"def run() -> int:\n    return 1\n")

    def get_topics(self) -> list[str]:
        self.calls.append("get_topics")
        return ["python"]

    def get_commits(self) -> list[SimpleNamespace]:
        self.calls.append("get_commits")
        return [
            SimpleNamespace(
                sha=self._head_sha,
                commit=SimpleNamespace(message="feat: update service"),
                files=[],
            )
        ]


class _ContentsOnlyRepo:
    """Simulates a repo without get_commits or pushed_at to verify contents-digest invalidation."""

    def __init__(self, owner: str, name: str, *, has_tests: bool = False) -> None:
        self.name = name
        self.full_name = f"{owner}/{name}"
        self.description = f"Contents-only {name}"
        self.language = "TypeScript"
        self.stargazers_count = 1
        self.forks_count = 0
        self.fork = False
        self._has_tests = has_tests
        self.calls: list[str] = []

    def get_readme(self) -> SimpleNamespace:
        self.calls.append("get_readme")
        return SimpleNamespace(decoded_content=b"# App\n## Setup\nRun `pnpm install`.")

    def get_contents(self, path: str) -> list[SimpleNamespace] | SimpleNamespace:
        self.calls.append(f"get_contents:{path}")
        if path == "":
            items = [SimpleNamespace(type="file", name="package.json", sha="pkg-1", size=100)]
            if self._has_tests:
                items.append(SimpleNamespace(type="dir", name="tests", sha="tests-1", size=0))
            return items
        return []

    def get_topics(self) -> list[str]:
        self.calls.append("get_topics")
        return []


class _RequesterRepo(_TrackedCommitRepo):
    def __init__(self, owner: str, name: str, *, head_sha: str, pushed_at: datetime, commit_etag: str) -> None:
        super().__init__(owner, name, head_sha=head_sha, pushed_at=pushed_at, etag=None)
        self._commit_etag = commit_etag
        self.next_status: int | None = None
        self.received_if_none_match: list[str | None] = []
        self._requester = SimpleNamespace(requestJson=self._request_json)

    def _request_json(
        self,
        verb: str,
        url: str,
        parameters: dict[str, object] | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict[str, str], str]:
        self.calls.append(f"requestJson:{verb}:{url}")
        inm = headers.get("If-None-Match") if headers else None
        self.received_if_none_match.append(inm)
        if self.next_status == 429:
            return 429, {}, json.dumps({"message": "rate limited"})
        if inm and inm == self._commit_etag:
            return 304, {"ETag": self._commit_etag}, ""
        payload = [{"sha": self._head_sha, "commit": {"message": "feat: commit"}, "files": []}]
        return 200, {"ETag": self._commit_etag}, json.dumps(payload)


def _mock_user(username: str, repos: list[object], *, public_repos: int | None = None) -> SimpleNamespace:
    return SimpleNamespace(
        login=username,
        name=username.title(),
        bio="Engineer",
        public_repos=len(repos) if public_repos is None else public_repos,
        followers=10,
        following=5,
        get_repos=lambda sort="updated": list(repos),
    )


def _create_pdf_bytes(text: str) -> bytes:
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 72), text)
    data = doc.tobytes()
    doc.close()
    return data


def test_per_repo_invalidation_for_changed_file_and_new_commit(monkeypatch: MonkeyPatch) -> None:
    github_service.clear_github_caches()
    base_time = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)
    repos = [
        _TrackedCommitRepo("student", f"repo-{i}", head_sha=f"sha-{i}-v1", pushed_at=base_time, has_tests=False)
        for i in range(6)
    ]

    monkeypatch.setattr(Github, "get_user", lambda self, _u: _mock_user("student", repos))

    # 1. Cold fetch inspects all 6 repos.
    cold = github_service.fetch_github_data("student", force_refresh=False)
    assert cold["cache_hit"] is False
    assert cold["repos_refreshed"] == 6
    assert cold["repos_cache_hits"] == 0
    assert cold["has_unit_tests"] is False
    assert isinstance(cold["fetched_at"], str) and cold["fetched_at"]
    for repo in repos:
        assert "get_readme" in repo.calls
        repo.calls.clear()

    # 2. Warm unchanged call reuses all 6 cached repos without deep inspection.
    warm = github_service.fetch_github_data("student", force_refresh=False)
    assert warm["cache_hit"] is True
    assert warm["repos_cache_hits"] == 6
    assert warm["repos_refreshed"] == 0
    assert warm["fetched_at"] == cold["fetched_at"]
    for repo in repos:
        assert "get_readme" not in repo.calls
        assert "get_topics" not in repo.calls
        assert not any(c.startswith("get_contents") for c in repo.calls)
        repo.calls.clear()

    # 3. Changed file + updated push on repo-2 invalidates only repo-2 (even with force_refresh=False).
    repos[2]._has_tests = True
    repos[2]._head_sha = "sha-2-v2"
    repos[2].pushed_at = base_time + timedelta(minutes=2)
    repos[2].updated_at = base_time + timedelta(minutes=2)

    after_file_change = github_service.fetch_github_data("student", force_refresh=False)
    assert after_file_change["cache_hit"] is False
    assert after_file_change["has_unit_tests"] is True
    assert after_file_change["repos_refreshed"] == 1
    assert after_file_change["repos_cache_hits"] == 5
    assert "get_readme" in repos[2].calls
    for idx, repo in enumerate(repos):
        if idx != 2:
            assert "get_readme" not in repo.calls
            assert "get_topics" not in repo.calls
        repo.calls.clear()

    # 4. New commit SHA on repo-4 under force_refresh=True still re-inspects ONLY repo-4.
    repos[4]._head_sha = "sha-4-v2"
    after_commit = github_service.fetch_github_data("student", force_refresh=True)
    assert after_commit["cache_hit"] is False
    assert after_commit["repos_refreshed"] == 1
    assert after_commit["repos_cache_hits"] == 5
    assert "get_readme" in repos[4].calls
    for idx, repo in enumerate(repos):
        if idx != 4:
            assert "get_readme" not in repo.calls
            assert "get_topics" not in repo.calls


def test_contents_digest_invalidates_only_changed_file_without_commit_metadata(monkeypatch: MonkeyPatch) -> None:
    github_service.clear_github_caches()
    repos = [_ContentsOnlyRepo("alice", "alpha", has_tests=False), _ContentsOnlyRepo("alice", "beta", has_tests=False)]
    monkeypatch.setattr(Github, "get_user", lambda self, _u: _mock_user("alice", repos))

    first = github_service.fetch_github_data("alice")
    assert first["cache_hit"] is False
    assert first["has_unit_tests"] is False
    for r in repos:
        r.calls.clear()

    repos[1]._has_tests = True
    second = github_service.fetch_github_data("alice")
    assert second["cache_hit"] is False
    assert second["has_unit_tests"] is True
    assert second["repos_refreshed"] == 1
    assert second["repos_cache_hits"] == 1
    assert "get_readme" not in repos[0].calls
    assert "get_readme" in repos[1].calls


def test_conditional_etag_304_and_rate_limit_fallback(monkeypatch: MonkeyPatch) -> None:
    github_service.clear_github_caches()
    ts = datetime(2026, 12, 10, 9, 0, tzinfo=timezone.utc)
    repo = _RequesterRepo("bob", "api", head_sha="aaa111", pushed_at=ts, commit_etag='"etag-v1"')
    monkeypatch.setattr(Github, "get_user", lambda self, _u: _mock_user("bob", [repo]))

    cold = github_service.fetch_github_data("bob")
    assert cold["cache_hit"] is False
    assert repo.received_if_none_match == [None]
    repo.calls.clear()

    # Warm check sends If-None-Match and trusts 304 without calling get_readme/get_contents.
    warm = github_service.fetch_github_data("bob")
    assert warm["cache_hit"] is True
    assert warm["fetched_at"] == cold["fetched_at"]
    assert repo.received_if_none_match[-1] == '"etag-v1"'
    assert "get_readme" not in repo.calls
    assert not any(c.startswith("get_contents") for c in repo.calls)
    repo.calls.clear()

    # Rate limit on conditional check serves cached repo honestly with rate_limited=True.
    repo.next_status = 429
    limited = github_service.fetch_github_data("bob")
    assert limited["cache_hit"] is True
    assert limited["rate_limited"] is True
    assert limited["fetched_at"] == cold["fetched_at"]
    repo.next_status = None
    repo.calls.clear()

    # Changed ETag + new SHA invalidates the repo.
    repo._commit_etag = '"etag-v2"'
    repo._head_sha = "bbb222"
    refreshed = github_service.fetch_github_data("bob")
    assert refreshed["cache_hit"] is False
    assert "get_readme" in repo.calls


def test_lru_cache_caps_profile_and_repo_entries(monkeypatch: MonkeyPatch) -> None:
    github_service.clear_github_caches()
    monkeypatch.setattr(github_service, "_PROFILE_CACHE_MAX_SIZE", 2)
    monkeypatch.setattr(github_service, "_REPO_CACHE_MAX_SIZE", 2)
    ts = datetime(2026, 12, 10, 9, 0, tzinfo=timezone.utc)

    users: dict[str, _TrackedCommitRepo] = {
        f"user{i}": _TrackedCommitRepo(f"user{i}", f"repo{i}", head_sha=f"sha-{i}", pushed_at=ts)
        for i in range(4)
    }
    monkeypatch.setattr(Github, "get_user", lambda self, username: _mock_user(username, [users[username]]))

    github_service.fetch_github_data("user0")
    github_service.fetch_github_data("user1")
    # Touch user0 so user1 becomes LRU.
    github_service.fetch_github_data("user0")
    github_service.fetch_github_data("user2")

    assert len(github_service._PROFILE_CACHE) == 2
    assert len(github_service._REPO_CACHE) == 2
    assert "user0" in github_service._PROFILE_CACHE
    assert "user2" in github_service._PROFILE_CACHE
    assert "user1" not in github_service._PROFILE_CACHE
    assert "user0/repo0" in github_service._REPO_CACHE
    assert "user2/repo2" in github_service._REPO_CACHE
    assert "user1/repo1" not in github_service._REPO_CACHE


def test_404_not_masked_by_stale_cache_and_fetch_errors_not_cached(monkeypatch: MonkeyPatch) -> None:
    github_service.clear_github_caches()
    ts = datetime(2026, 12, 10, 9, 0, tzinfo=timezone.utc)
    repo = _TrackedCommitRepo("carol", "svc", head_sha="s1", pushed_at=ts)

    monkeypatch.setattr(Github, "get_user", lambda self, _u: _mock_user("carol", [repo]))
    first = github_service.fetch_github_data("carol")
    assert first["cache_hit"] is False

    # User-level rate limit falls back honestly to cached profile.
    def _rate_limit(self, _u: str):
        raise RateLimitExceededException(403, {"message": "API rate limit exceeded"}, {})

    monkeypatch.setattr(Github, "get_user", _rate_limit)
    fallback = github_service.fetch_github_data("carol")
    assert fallback["cache_hit"] is True
    assert fallback["rate_limited"] is True
    assert fallback["fetched_at"] == first["fetched_at"]

    # User-level 404 surfaces error honestly instead of returning stale data.
    def _not_found(self, _u: str):
        raise UnknownObjectException(404, {"message": "Not Found"}, {})

    monkeypatch.setattr(Github, "get_user", _not_found)
    missing = github_service.fetch_github_data("carol")
    assert missing["score"] == 0
    assert missing["cache_hit"] is False
    assert "not found" in str(missing["reason"]).lower()

    # Repo-level GithubException during inspection prevents caching broken entry.
    github_service.clear_github_caches()
    broken_repo = _TrackedCommitRepo("dave", "flaky", head_sha="f1", pushed_at=ts)
    fail_once = {"flag": True}

    def _flaky_readme() -> SimpleNamespace:
        if fail_once["flag"]:
            fail_once["flag"] = False
            raise GithubException(500, {"message": "Internal Error"}, {})
        return SimpleNamespace(decoded_content=b"# Recovered\n## Setup\nRun tests.")

    broken_repo.get_readme = _flaky_readme  # type: ignore[method-assign]
    monkeypatch.setattr(Github, "get_user", lambda self, _u: _mock_user("dave", [broken_repo]))
    errored = github_service.fetch_github_data("dave")
    assert errored["repositories"][0]["has_readme"] is False
    assert "dave/flaky" not in github_service._REPO_CACHE

    recovered = github_service.fetch_github_data("dave")
    assert recovered["repositories"][0]["has_readme"] is True
    assert "dave/flaky" in github_service._REPO_CACHE


def test_pdf_hash_cache_skips_reextraction_and_is_bounded(monkeypatch: MonkeyPatch) -> None:
    main.clear_pdf_extract_cache()
    monkeypatch.setenv("LLM_PROVIDER", "static")
    monkeypatch.setenv("INTERNAL_SERVICE_KEY", "test-secret-key-1234")
    monkeypatch.setattr(main, "_PDF_CACHE_MAX_SIZE", 2)

    pdf_a = _create_pdf_bytes(
        "EXPERIENCE\nBuilt APIs reducing latency by 30% for 500 users.\n"
        "SKILLS\nPython FastAPI PostgreSQL Docker Git."
    )
    pdf_b = _create_pdf_bytes("EXPERIENCE\nLed backend service migration.\nSKILLS\nGo Redis.")
    pdf_c = _create_pdf_bytes("EXPERIENCE\nCreated analytics pipeline.\nSKILLS\nPython SQL.")

    real_open = pymupdf.open
    open_calls = 0

    def _counting_open(*args, **kwargs):
        nonlocal open_calls
        open_calls += 1
        return real_open(*args, **kwargs)

    headers = {"Authorization": "Bearer test-secret-key-1234"}
    with patch("main.pymupdf.open", side_effect=_counting_open):
        r1 = client.post("/extract-pdf", headers=headers, files={"file": ("v1.pdf", pdf_a, "application/pdf")})
        r2 = client.post("/extract-pdf", headers=headers, files={"file": ("v2.pdf", pdf_a, "application/pdf")})
        # Mutating returned dict cannot affect cache.
        body1 = r1.json()
        body1["layout_geometry"]["format"] = "corrupted"
        r3 = client.post("/review/resume", headers=headers, files={"file": ("resume.pdf", pdf_a, "application/pdf")})
        # Corrupted PDF is not cached.
        bad = client.post("/extract-pdf", headers=headers, files={"file": ("bad.pdf", b"not-a-pdf", "application/pdf")})
        # Upload B and C to trigger LRU eviction of A.
        client.post("/extract-pdf", headers=headers, files={"file": ("b.pdf", pdf_b, "application/pdf")})
        client.post("/extract-pdf", headers=headers, files={"file": ("c.pdf", pdf_c, "application/pdf")})

    assert r1.status_code == 200 and r1.json()["cache_hit"] is False
    assert r2.status_code == 200 and r2.json()["cache_hit"] is True
    assert r2.json()["fetched_at"] == r1.json()["fetched_at"]
    assert r3.status_code == 200 and r3.json()["cache_hit"] is True
    assert r3.json()["fetched_at"] == r1.json()["fetched_at"]
    assert bad.status_code == 400
    assert open_calls == 4  # pdf_a (1), bad.pdf (1), pdf_b (1), pdf_c (1)
    assert len(main._PDF_EXTRACT_CACHE) == 2

    # Confirm pdf_a was evicted as LRU and is re-extracted on next request.
    with patch("main.pymupdf.open", side_effect=_counting_open):
        r4 = client.post("/extract-pdf", headers=headers, files={"file": ("v3.pdf", pdf_a, "application/pdf")})
    assert r4.status_code == 200
    assert r4.json()["cache_hit"] is False
    assert open_calls == 5


def test_analyze_profile_and_review_github_expose_freshness_metadata(monkeypatch: MonkeyPatch) -> None:
    main.clear_pdf_extract_cache()
    github_service.clear_github_caches()
    monkeypatch.setenv("LLM_PROVIDER", "static")
    monkeypatch.setenv("INTERNAL_SERVICE_KEY", "test-secret-key-1234")
    headers = {"Authorization": "Bearer test-secret-key-1234"}

    ts = datetime(2026, 12, 10, 9, 0, tzinfo=timezone.utc)
    repo = _TrackedCommitRepo("eve", "portfolio", head_sha="h1", pushed_at=ts, has_tests=False)
    monkeypatch.setattr(Github, "get_user", lambda self, _u: _mock_user("eve", [repo]))

    pdf_bytes = _create_pdf_bytes(
        "EXPERIENCE\nBuilt placement dashboard for 200 students, cut latency by 40%.\n"
        "SKILLS\nPython FastAPI React TypeScript PostgreSQL Docker Git."
    )

    first_gh = client.get("/review/github/eve", headers=headers)
    assert first_gh.status_code == 200
    assert first_gh.json()["cache_hit"] is False
    assert first_gh.json()["fetched_at"]

    second_gh = client.get("/review/github/eve", headers=headers)
    assert second_gh.status_code == 200
    assert second_gh.json()["cache_hit"] is True
    assert second_gh.json()["fetched_at"] == first_gh.json()["fetched_at"]

    # First analyze-profile: PDF cold, GitHub warm -> overall cache_hit False.
    analyze1 = client.post(
        "/analyze-profile",
        headers=headers,
        data={"github_username": "eve"},
        files={"resume": ("resume.pdf", copy.copy(pdf_bytes), "application/pdf")},
    )
    assert analyze1.status_code == 200
    p1 = analyze1.json()
    assert p1["resume_review"]["cache_hit"] is False
    assert p1["github_review"]["cache_hit"] is True
    assert p1["cache_hit"] is False
    assert p1["fetched_at"]

    # Second analyze-profile: both PDF and GitHub warm -> overall cache_hit True.
    analyze2 = client.post(
        "/analyze-profile",
        headers=headers,
        data={"github_username": "eve"},
        files={"resume": ("resume.pdf", copy.copy(pdf_bytes), "application/pdf")},
    )
    assert analyze2.status_code == 200
    p2 = analyze2.json()
    assert p2["resume_review"]["cache_hit"] is True
    assert p2["github_review"]["cache_hit"] is True
    assert p2["cache_hit"] is True
    assert p2["fetched_at"] == min(p2["resume_review"]["fetched_at"], p2["github_review"]["fetched_at"])

    # Stream endpoint also reuses cached PDF bytes for resume & linkedin.
    stream_res = client.post(
        "/analyze-profile/stream",
        headers=headers,
        data={"github_username": "eve"},
        files={
            "resume": ("resume.pdf", pdf_bytes, "application/pdf"),
            "linkedin_pdf": ("linkedin.pdf", pdf_bytes, "application/pdf"),
        },
    )
    assert stream_res.status_code == 200
    events = [json.loads(line) for line in stream_res.text.splitlines() if line.strip()]
    complete = events[-1]["result"]
    assert complete["resume_review"]["cache_hit"] is True
    assert complete["linkedin_review"]["cache_hit"] is True
    assert complete["github_review"]["cache_hit"] is True
    assert complete["cache_hit"] is True
