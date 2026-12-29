"""Regression tests for flexible interview round planning and direct coding access (Issue #106)."""

from __future__ import annotations

from fastapi.testclient import TestClient

from agent.context_adapter import adapt_resume
from agent.session import (
    build_agent_system_prompt,
    detect_jd_round_signal,
    resolve_round_format,
)
from app import create_app
from livekit_worker import _interview_instructions, _session_config_from_metadata
from scoring.schemas import InterviewContext, SessionConfig


def test_context_adapter_preserves_target_company_and_job_description():
    metadata = {
        "targetRole": "Backend Engineer",
        "config": {
            "targetCompany": "Acme Corp",
            "jobDescription": "Process includes a live coding round in Python.",
        },
    }
    ctx = adapt_resume(metadata)
    assert ctx.target_company == "Acme Corp"
    assert ctx.job_description == "Process includes a live coding round in Python."


def test_session_config_question_counts_scale_and_honor_overrides():
    ctx = InterviewContext(target_role="Backend Engineer")

    cfg_15 = _session_config_from_metadata({"durationMinutes": 15}, ctx)
    assert (cfg_15.technical_question_count, cfg_15.project_deep_dive_count, cfg_15.hr_question_count) == (4, 1, 1)

    cfg_20 = _session_config_from_metadata({"durationMinutes": 20}, ctx)
    assert (cfg_20.technical_question_count, cfg_20.project_deep_dive_count, cfg_20.hr_question_count) == (6, 2, 1)

    cfg_override = _session_config_from_metadata(
        {
            "durationMinutes": 15,
            "config": {
                "questionCounts": {"technical": 99, "project": 3, "hr": 0},
            },
        },
        ctx,
    )
    assert cfg_override.technical_question_count == 12
    assert cfg_override.project_deep_dive_count == 3
    assert cfg_override.hr_question_count == 1


def test_detect_jd_round_signal_and_resolution():
    assert detect_jd_round_signal("No coding round; case study only.") == "no_coding"
    assert detect_jd_round_signal("Interview has a live coding round in Go.") == "coding_stated"
    assert detect_jd_round_signal("System design discussion followed by a coding assessment.") == "viva_then_coding"
    assert detect_jd_round_signal("General backend engineer responsibilities.") == "none"

    backend_no_coding = InterviewContext(
        target_role="Backend Engineer",
        job_description="Oral technical discussion only, no coding.",
    )
    assert resolve_round_format(backend_no_coding, SessionConfig()) == "viva_only"

    backend_explicit_override = InterviewContext(
        target_role="Backend Engineer",
        job_description="Live coding assessment required.",
    )
    assert resolve_round_format(backend_explicit_override, SessionConfig(round_format="viva_only")) == "viva_only"


def test_instructions_omit_coding_prompt_for_no_coding_and_avoid_unverified_company_claims():
    ctx = InterviewContext(
        target_role="Backend Engineer",
        target_company="Stripe",
        job_description="No live coding required.",
    )
    cfg = _session_config_from_metadata(
        {"config": {"noCoding": True, "difficulty": "medium"}},
        ctx,
    )
    assert cfg.round_format == "viva_only"
    assert cfg.include_coding is False

    worker_prompt = _interview_instructions(ctx, cfg)
    session_prompt = build_agent_system_prompt(ctx, cfg)
    for prompt in (worker_prompt, session_prompt):
        assert "Monaco IDE" not in prompt
        assert "Round 2" not in prompt
        assert "do not claim unverified company-specific interview steps" in prompt
        assert "Stripe" in prompt

    auto_ctx = InterviewContext(target_role="Backend Engineer", skills=["Python"])
    auto_cfg = _session_config_from_metadata({"config": {"roundFormat": "auto"}}, auto_ctx)
    auto_prompt = _interview_instructions(auto_ctx, auto_cfg)
    assert "Do not assume a mandatory two-round company process" in auto_prompt


def test_direct_coding_access_bypasses_viva_gate_when_requested_or_stated_in_jd(monkeypatch):
    monkeypatch.setenv("INTERNAL_SERVICE_KEY", "test-internal-secret")
    monkeypatch.setattr("app.save_coding_interview_session", lambda *args, **kwargs: "coding_direct_1")
    app = create_app(require_auth=True)
    client = TestClient(app)
    headers = {"Authorization": "Bearer test-internal-secret"}
    candidate_id = "student_direct_test_106"

    # Without direct flag or coding JD, default gating still locks access
    locked = client.get(f"/api/interview/coding-problems?student_id={candidate_id}", headers=headers)
    assert locked.status_code == 200
    assert locked.json()["status"] == "locked"
    assert locked.json()["round1_completed"] is False

    # Explicit direct=true unlocks problems without lying about round1_completed
    direct = client.get(
        f"/api/interview/coding-problems?student_id={candidate_id}&direct=true",
        headers=headers,
    )
    assert direct.status_code == 200
    direct_data = direct.json()
    assert direct_data["status"] == "ok"
    assert direct_data["direct_access"] is True
    assert direct_data["round1_completed"] is False
    assert len(direct_data["problems"]) >= 3

    # JD stating a coding round also unlocks direct coding evaluation
    jd_eval = client.post(
        "/api/interview/coding-evaluate",
        headers=headers,
        json={
            "student_id": candidate_id,
            "problem_id": "two_sum",
            "language": "python",
            "code": "def two_sum(nums, target):\n    seen = {}\n    for i, n in enumerate(nums):\n        if target - n in seen: return [seen[target - n], i]\n        seen[n] = i\n    return []",
            "job_description": "Includes a live coding round in Python.",
        },
    )
    assert jd_eval.status_code == 200
    jd_eval_data = jd_eval.json()
    assert jd_eval_data["status"] == "ok"
    assert jd_eval_data["direct_access"] is True
    assert jd_eval_data["round1_completed"] is False
