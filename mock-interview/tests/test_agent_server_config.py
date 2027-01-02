from __future__ import annotations

import pytest

import livekit_worker


class _FakeExecutorType:
    THREAD = "thread-sentinel"
    PROCESS = "process-sentinel"


def test_build_agent_server_options_defaults_when_unconstrained(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("RENDER", raising=False)
    monkeypatch.delenv("LIVEKIT_LOW_MEMORY", raising=False)
    monkeypatch.delenv("LIVEKIT_JOB_EXECUTOR_TYPE", raising=False)
    monkeypatch.delenv("LIVEKIT_NUM_IDLE_PROCESSES", raising=False)
    monkeypatch.delenv("LIVEKIT_LOAD_THRESHOLD", raising=False)
    monkeypatch.setattr(livekit_worker, "JobExecutorType", _FakeExecutorType)

    assert livekit_worker._build_agent_server_options() == {}


def test_build_agent_server_options_low_memory_on_render(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RENDER", "true")
    monkeypatch.delenv("LIVEKIT_LOW_MEMORY", raising=False)
    monkeypatch.delenv("LIVEKIT_JOB_EXECUTOR_TYPE", raising=False)
    monkeypatch.delenv("LIVEKIT_NUM_IDLE_PROCESSES", raising=False)
    monkeypatch.delenv("LIVEKIT_LOAD_THRESHOLD", raising=False)
    monkeypatch.setattr(livekit_worker, "JobExecutorType", _FakeExecutorType)

    options = livekit_worker._build_agent_server_options()
    assert options == {
        "job_executor_type": _FakeExecutorType.THREAD,
        "num_idle_processes": 0,
        "load_threshold": 0.9,
    }


def test_build_agent_server_options_respects_explicit_overrides(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RENDER", "true")
    monkeypatch.setenv("LIVEKIT_JOB_EXECUTOR_TYPE", "process")
    monkeypatch.setenv("LIVEKIT_NUM_IDLE_PROCESSES", "1")
    monkeypatch.setenv("LIVEKIT_LOAD_THRESHOLD", "0.8")
    monkeypatch.setattr(livekit_worker, "JobExecutorType", _FakeExecutorType)

    options = livekit_worker._build_agent_server_options()
    assert options == {
        "job_executor_type": _FakeExecutorType.PROCESS,
        "num_idle_processes": 1,
        "load_threshold": 0.8,
    }


def test_build_agent_server_options_ignores_invalid_numeric_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("RENDER", raising=False)
    monkeypatch.setenv("LIVEKIT_LOW_MEMORY", "1")
    monkeypatch.setenv("LIVEKIT_NUM_IDLE_PROCESSES", "abc")
    monkeypatch.setenv("LIVEKIT_LOAD_THRESHOLD", "not-a-float")
    monkeypatch.setattr(livekit_worker, "JobExecutorType", _FakeExecutorType)

    options = livekit_worker._build_agent_server_options()
    assert options == {"job_executor_type": _FakeExecutorType.THREAD}
