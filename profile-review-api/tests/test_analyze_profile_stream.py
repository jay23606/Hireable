import asyncio
import json
import threading
import time
from typing import Any
from unittest.mock import patch

import pymupdf
import pytest
from fastapi.testclient import TestClient
from pytest import MonkeyPatch
from starlette.datastructures import Headers, UploadFile

from main import analyze_profile_stream, app

client = TestClient(app)


def create_one_page_resume() -> bytes:
    document = pymupdf.open()
    page = document.new_page()
    page.insert_text(
        (72, 72),
        "EXPERIENCE\n"
        "Built and launched a student placement dashboard used by 200 candidates.\n"
        "Led development of typed APIs and reduced response time by 35 percent.\n"
        "SKILLS\nPython FastAPI PostgreSQL Git GitHub Docker testing automation.",
    )
    pdf_bytes = document.tobytes()
    document.close()
    return pdf_bytes


class _FakeRequest:
    def __init__(self, disconnected_after: float | None = None) -> None:
        self._start = time.monotonic()
        self._disconnected_after = disconnected_after
        self._manual_disconnect = False

    def disconnect(self) -> None:
        self._manual_disconnect = True

    async def is_disconnected(self) -> bool:
        if self._manual_disconnect:
            return True
        if self._disconnected_after is not None:
            return (time.monotonic() - self._start) >= self._disconnected_after
        return False


def _make_upload(filename: str, content: bytes, content_type: str = "application/pdf") -> UploadFile:
    import io

    return UploadFile(
        file=io.BytesIO(content),
        filename=filename,
        headers=Headers({"content-type": content_type}),
    )


def _parse_ndjson(raw: str) -> list[dict[str, Any]]:
    return [json.loads(line) for line in raw.splitlines() if line.strip()]


@pytest.mark.asyncio
async def test_stream_emits_fast_resume_before_slow_github_finishes(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "static")
    github_release = threading.Event()
    github_started = threading.Event()

    def slow_github(username: str, force_refresh: bool = False) -> dict[str, Any]:
        github_started.set()
        github_release.wait(timeout=2.0)
        return {
            "username": username,
            "repositories": [],
            "reason": "GitHub profile unreachable",
            "score": 0,
        }

    req = _FakeRequest()
    with patch("main.fetch_github_data", side_effect=slow_github):
        response = await analyze_profile_stream(
            request=req,  # type: ignore[arg-type]
            resume=_make_upload("resume.pdf", create_one_page_resume()),
            github_username="slow-user",
            leetcode_url="",
            linkedin_pdf=None,
            force_refresh=True,
            _auth="authorized",
        )
        assert response.media_type == "application/x-ndjson"

        iterator = response.body_iterator.__aiter__()
        started_event = json.loads((await iterator.__anext__()).decode("utf-8"))
        assert started_event["type"] == "started"
        assert started_event["pillars"]["resume"] == "running"
        assert started_event["pillars"]["github"] == "running"
        assert started_event["pillars"]["leetcode"] == "skipped"
        assert started_event["pillars"]["linkedin"] == "skipped"

        resume_event = json.loads((await iterator.__anext__()).decode("utf-8"))
        assert resume_event["type"] == "pillar"
        assert resume_event["pillar"] == "resume"
        assert resume_event["status"] == "completed"
        assert resume_event["data"]["score"] > 0
        # Crucial assertion: resume arrived while GitHub was still blocked.
        assert not github_release.is_set()

        github_release.set()
        remaining: list[dict[str, Any]] = []
        async for chunk in iterator:
            raw_text = chunk.decode("utf-8") if isinstance(chunk, bytes) else chunk
            remaining.extend(_parse_ndjson(raw_text))

        assert any(e["type"] == "pillar" and e["pillar"] == "github" and e["status"] == "error" for e in remaining)
        complete_event = next(e for e in remaining if e["type"] == "complete")
        assert complete_event["result"]["resume_review"]["score"] == resume_event["data"]["score"]
        assert complete_event["result"]["github_error"] == "GitHub profile unreachable"


@pytest.mark.asyncio
async def test_stream_cancels_pending_pillars_on_client_disconnect(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "static")
    cancelled = False

    async def hanging_github(_username: str, _force_refresh: bool) -> tuple[None, None]:
        nonlocal cancelled
        try:
            await asyncio.sleep(5.0)
            return None, None
        except asyncio.CancelledError:
            cancelled = True
            raise

    req = _FakeRequest()
    with patch("main._evaluate_github_pillar", side_effect=hanging_github):
        response = await analyze_profile_stream(
            request=req,  # type: ignore[arg-type]
            resume=_make_upload("resume.pdf", create_one_page_resume()),
            github_username="hanging-user",
            leetcode_url="",
            linkedin_pdf=None,
            force_refresh=True,
            _auth="authorized",
        )

        events: list[dict[str, Any]] = []
        async for chunk in response.body_iterator:
            raw_text = chunk.decode("utf-8") if isinstance(chunk, bytes) else chunk
            for evt in _parse_ndjson(raw_text):
                events.append(evt)
                if evt["type"] == "pillar" and evt["pillar"] == "resume":
                    req.disconnect()

        assert any(e["type"] == "pillar" and e["pillar"] == "resume" for e in events)
        assert not any(e["type"] == "complete" for e in events)
        assert cancelled is True


def test_stream_endpoint_isolates_invalid_linkedin_and_missing_optional_pillars(
    monkeypatch: MonkeyPatch,
) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "static")
    monkeypatch.setenv("INTERNAL_SERVICE_KEY", "test-secret-key-1234")
    response = client.post(
        "/analyze-profile/stream",
        headers={"Authorization": "Bearer test-secret-key-1234"},
        data={
            "github_username": "",
            "leetcode_url": "",
            "force_refresh": "true",
        },
        files={
            "resume": ("resume.pdf", create_one_page_resume(), "application/pdf"),
            "linkedin_pdf": ("linkedin.txt", b"not-a-pdf", "text/plain"),
        },
    )

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/x-ndjson")
    events = _parse_ndjson(response.text)
    assert events[0]["type"] == "started"
    assert events[0]["pillars"]["github"] == "skipped"
    assert events[0]["pillars"]["leetcode"] == "skipped"
    assert events[0]["pillars"]["linkedin"] == "running"

    resume_event = next(e for e in events if e["type"] == "pillar" and e["pillar"] == "resume")
    assert resume_event["status"] == "completed"
    assert resume_event["data"]["score"] > 0

    linkedin_event = next(e for e in events if e["type"] == "pillar" and e["pillar"] == "linkedin")
    assert linkedin_event["status"] == "error"
    assert linkedin_event["error"] == "Upload a PDF or DOCX file with a supported content type."

    complete_event = events[-1]
    assert complete_event["type"] == "complete"
    assert complete_event["result"]["linkedin_review"] is None


def test_stream_endpoint_reports_missing_resume_honestly(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "static")
    monkeypatch.setenv("INTERNAL_SERVICE_KEY", "test-secret-key-1234")
    response = client.post(
        "/analyze-profile/stream",
        headers={"Authorization": "Bearer test-secret-key-1234"},
        data={"github_username": "", "leetcode_url": "", "force_refresh": "true"},
    )
    assert response.status_code == 200
    events = _parse_ndjson(response.text)
    resume_event = next(e for e in events if e["type"] == "pillar" and e["pillar"] == "resume")
    assert resume_event["status"] == "error"
    assert resume_event["error"] == "No resume document provided."
    assert events[-1]["type"] == "complete"


def test_stream_endpoint_handles_pillar_exceptions_and_auth(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "static")
    monkeypatch.setenv("INTERNAL_SERVICE_KEY", "test-secret-key-1234")

    unauth = client.post("/analyze-profile/stream", headers={"Authorization": "Bearer wrong"})
    assert unauth.status_code == 403

    with patch("main.fetch_github_data", side_effect=RuntimeError("GitHub down")), \
         patch("main.fetch_leetcode_stats", side_effect=RuntimeError("LeetCode timeout")):
        response = client.post(
            "/analyze-profile/stream",
            headers={"Authorization": "Bearer test-secret-key-1234"},
            data={
                "github_username": "someuser",
                "leetcode_url": "https://leetcode.com/u/someuser",
                "force_refresh": "true",
            },
            files={"resume": ("resume.pdf", create_one_page_resume(), "application/pdf")},
        )

    assert response.status_code == 200
    events = _parse_ndjson(response.text)
    assert next(e for e in events if e["type"] == "pillar" and e["pillar"] == "resume")["status"] == "completed"
    assert next(e for e in events if e["type"] == "pillar" and e["pillar"] == "github")["status"] == "error"
    assert next(e for e in events if e["type"] == "pillar" and e["pillar"] == "leetcode")["status"] == "error"
    assert events[-1]["type"] == "complete"
