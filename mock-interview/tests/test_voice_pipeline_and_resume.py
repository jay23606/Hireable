from __future__ import annotations

import json
import sys
import types

from fastapi.testclient import TestClient

import livekit_worker
from agent.session import InterviewSession
from app import create_app
from livekit_worker import (
    _build_agent_session,
    _build_room_options,
    _parse_control_event,
    _voice_pipeline_options_from_metadata,
)
from scoring.schemas import InterviewContext, TranscriptTurn


class FakeLLM:
    def complete(self, system_prompt: str, user_prompt: str) -> dict[str, object]:
        return {
            "interview_score": 81,
            "summary": "Resumed session scored cleanly.",
            "strengths": ["Clear answers"],
            "improvement_areas": ["Quantify results"],
            "dimension_scores": {
                "communication": {"score": 82, "feedback": "Clear"},
                "technical_depth": {"score": 80, "feedback": "Solid"},
                "behavioral": {"score": 81, "feedback": "Balanced"},
            },
        }


class FakeTTS:
    def synthesize(self, text: str) -> bytes:
        return f"audio:{text}".encode()


class FakeResultStore:
    def save(self, student_id: str, result: object) -> None:
        return None


class FakeSessionResultStore:
    def save_transcript(self, interview_id: str, transcript: object) -> None:
        return None

    def save(self, interview_id: str, result: object) -> None:
        return None


def test_voice_pipeline_options_defaults_and_clamping() -> None:
    defaults = _voice_pipeline_options_from_metadata({})
    assert defaults == {
        "allow_interruptions": True,
        "min_interruption_duration": 0.5,
        "min_interruption_words": 1,
        "min_endpointing_delay": 0.6,
        "max_endpointing_delay": 3.0,
        "turn_detection": "vad",
        "echo_cancellation": True,
        "noise_suppression": True,
        "auto_gain_control": True,
    }

    custom = _voice_pipeline_options_from_metadata(
        {
            "config": {
                "allowInterruptions": "false",
                "minInterruptionDuration": 9.0,
                "minInterruptionWords": 12,
                "minEndpointingDelay": 1.8,
                "maxEndpointingDelay": 0.4,  # clamped >= minEndpointingDelay
                "turnDetection": "invalid_mode",
                "echoCancellation": False,
                "noiseSuppression": True,
                "autoGainControl": "no",
            }
        }
    )
    assert custom["allow_interruptions"] is False
    assert custom["min_interruption_duration"] == 2.0
    assert custom["min_interruption_words"] == 5
    assert custom["min_endpointing_delay"] == 1.8
    assert custom["max_endpointing_delay"] == 1.8
    assert custom["turn_detection"] == "vad"
    assert custom["echo_cancellation"] is False
    assert custom["noise_suppression"] is True
    assert custom["auto_gain_control"] is False


def test_agent_session_and_room_options_configure_vad_and_fall_back(monkeypatch) -> None:
    captured_calls: list[dict[str, object]] = []

    class StrictSession:
        def __init__(self, **kwargs: object) -> None:
            captured_calls.append(kwargs)
            if "min_interruption_words" in kwargs:
                raise TypeError("extended option unsupported")

    monkeypatch.setattr(livekit_worker, "AgentSession", StrictSession)
    pipeline = _voice_pipeline_options_from_metadata({})
    _build_agent_session(
        llm="fake-llm",
        stt="fake-stt",
        tts="fake-tts",
        pipeline_options=pipeline,
        vad="fake-vad",
    )

    assert len(captured_calls) == 2
    assert captured_calls[0]["vad"] == "fake-vad"
    assert captured_calls[0]["allow_interruptions"] is True
    assert captured_calls[0]["min_endpointing_delay"] == 0.6
    assert captured_calls[0]["max_endpointing_delay"] == 3.0
    assert captured_calls[0]["turn_detection"] == "vad"
    assert captured_calls[1]["allow_interruptions"] is True
    assert "min_interruption_words" not in captured_calls[1]

    fake_room_io = types.ModuleType("livekit.agents.voice.room_io")

    class FakeAudioInputOptions:
        def __init__(self, **kwargs: object) -> None:
            self.kwargs = kwargs

    class FakeRoomOptions:
        def __init__(self, **kwargs: object) -> None:
            self.kwargs = kwargs

    fake_room_io.AudioInputOptions = FakeAudioInputOptions  # type: ignore[attr-defined]
    fake_room_io.RoomOptions = FakeRoomOptions  # type: ignore[attr-defined]

    fake_livekit = types.ModuleType("livekit")
    fake_agents = types.ModuleType("livekit.agents")
    fake_voice = types.ModuleType("livekit.agents.voice")
    monkeypatch.setitem(sys.modules, "livekit", fake_livekit)
    monkeypatch.setitem(sys.modules, "livekit.agents", fake_agents)
    monkeypatch.setitem(sys.modules, "livekit.agents.voice", fake_voice)
    monkeypatch.setitem(sys.modules, "livekit.agents.voice.room_io", fake_room_io)

    room_opts = _build_room_options(pipeline)
    assert isinstance(room_opts, FakeRoomOptions)
    audio_input = room_opts.kwargs["audio_input"]
    assert isinstance(audio_input, FakeAudioInputOptions)
    assert audio_input.kwargs["echo_cancellation"] is True
    assert audio_input.kwargs["noise_suppression"] is True
    assert audio_input.kwargs["auto_gain_control"] is True


def test_parse_control_event_recognizes_interrupt_pause_resume_finish() -> None:
    for event_name in (
        "interview:finish",
        "interview:interrupt",
        "interview:pause",
        "interview:resume",
    ):
        payload = json.dumps({"event": event_name, "payload": {}}).encode("utf-8")
        assert _parse_control_event(payload) == event_name

    assert _parse_control_event(b"not-json") is None
    assert _parse_control_event(json.dumps({"event": "interview:unknown"}).encode("utf-8")) is None


def test_session_restore_state_preserves_question_and_validates_bounds() -> None:
    session = InterviewSession(
        InterviewContext(target_role="Backend Engineer", projects=["Order API"], skills=["Python"]),
        FakeLLM(),
    )
    transcript = [
        TranscriptTurn(speaker="ai", text="Welcome", turn_id=1, timestamp_sec=0.0),
        TranscriptTurn(speaker="ai", text=session.questions[0], turn_id=2, timestamp_sec=1.0),
        TranscriptTurn(speaker="student", text="I build APIs.", turn_id=3, timestamp_sec=5.0),
        TranscriptTurn(speaker="ai", text=session.questions[1], turn_id=4, timestamp_sec=6.0),
    ]
    session.restore_state(question_number=2, transcript=transcript, elapsed_seconds=45.0)
    assert session.question_number == 2
    assert len(session.transcript) == 4
    assert session.elapsed_seconds >= 45.0

    # Advancing continues from question 3 rather than restarting at question 1
    session.accept_answer("I owned the idempotent payment retry layer and verified it with tests.")
    q3 = session.next_question()
    assert session.question_number == 3
    assert "Order API" in q3

    # Out-of-bounds question number and empty transcript past Q0 are rejected
    try:
        session.restore_state(question_number=99, transcript=transcript)
    except ValueError as exc:
        assert "question_number" in str(exc)
    else:
        raise AssertionError("expected ValueError for out-of-bounds question_number")

    fresh = InterviewSession(InterviewContext(target_role="Backend Engineer"), FakeLLM())
    try:
        fresh.restore_state(question_number=1, transcript=[])
    except ValueError as exc:
        assert "transcript" in str(exc)
    else:
        raise AssertionError("expected ValueError for empty transcript")


def test_ws_resume_continues_from_checkpoint_and_snapshot_without_restarting_at_q1() -> None:
    app = create_app(
        llm=FakeLLM(),
        tts=FakeTTS(),
        result_store=FakeResultStore(),
        session_result_store=FakeSessionResultStore(),
        require_auth=False,
    )
    client = TestClient(app)

    # Start session and advance to Q2
    with client.websocket_connect("/ws/interview") as ws1:
        ws1.send_json(
            {
                "event": "start",
                "interview_id": "intv_resume_1",
                "resume": {
                    "name": "Asha",
                    "target_role": "Backend Engineer",
                    "text": "SKILLS\nPython\nPROJECTS\nOrder API",
                },
            }
        )
        ws1.receive_json()  # greeting
        q1 = ws1.receive_json()
        assert q1["event"] == "question"
        ws1.send_json({"event": "answer", "text": "I am a backend engineer working with Python."})
        q2 = ws1.receive_json()
        assert q2["event"] == "question"
        assert "Order API" in q2["text"]

    # Reconnect using checkpoint: must resume at Q2, NOT Q1
    with client.websocket_connect("/ws/interview") as ws2:
        ws2.send_json({"event": "resume", "interview_id": "intv_resume_1"})
        resumed = ws2.receive_json()
        assert resumed["event"] == "resumed"
        assert resumed["question_number"] == 2
        assert resumed["current_question"] is not None
        assert "Order API" in resumed["current_question"]

        ws2.send_json(
            {
                "event": "answer",
                "text": "I owned the idempotent retry service and added contract tests.",
            }
        )
        q3 = ws2.receive_json()
        assert q3["event"] == "question"
        assert "trade-off" in q3["text"].lower()

        ws2.send_json({"event": "finish"})
        result = ws2.receive_json()
        assert result["event"] == "result"

    # Resuming a completed session must fail honestly
    with client.websocket_connect("/ws/interview") as ws3:
        ws3.send_json({"event": "resume", "interview_id": "intv_resume_1"})
        err = ws3.receive_json()
        assert err["event"] == "error"
        assert "completed" in err["message"].lower()

    # Reconnect from client snapshot (simulates server restart without checkpoint)
    with client.websocket_connect("/ws/interview") as ws4:
        ws4.send_json(
            {
                "event": "resume",
                "interview_id": "intv_snapshot_2",
                "question_number": 2,
                "transcript": [
                    {"speaker": "ai", "text": "Hello", "turn_id": 1, "timestamp_sec": 0.0},
                    {"speaker": "student", "text": "I build Python APIs.", "turn_id": 2, "timestamp_sec": 3.0},
                ],
                "resume": {
                    "target_role": "Backend Engineer",
                    "text": "SKILLS\nPython\nPROJECTS\nLedger API",
                },
            }
        )
        resumed = ws4.receive_json()
        assert resumed["event"] == "resumed"
        assert resumed["question_number"] == 2
        assert "Ledger API" in resumed["current_question"]

    # Missing interview_id or missing checkpoint snapshot fails with explicit error
    with client.websocket_connect("/ws/interview") as ws5:
        ws5.send_json({"event": "resume"})
        err = ws5.receive_json()
        assert err["event"] == "error"
        assert "interview_id" in err["message"]

    with client.websocket_connect("/ws/interview") as ws6:
        ws6.send_json({"event": "resume", "interview_id": "intv_missing"})
        err2 = ws6.receive_json()
        assert err2["event"] == "error"
        assert "checkpoint" in err2["message"].lower()
