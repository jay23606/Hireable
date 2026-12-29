from __future__ import annotations

import livekit_worker
from livekit_worker import (
    DEFAULT_CURRENCY_KEYTERMS,
    StageLatencyTracker,
    _build_stt_instance,
    _build_tts_instance,
    _build_voice_keyterms,
    _voice_config_from_metadata,
)
from scoring.schemas import InterviewContext, SessionConfig


def test_stage_latency_tracker_computes_monotonic_deltas_and_rejects_inversions() -> None:
    timestamps = iter([10.0, 10.25, 10.65, 10.85, 11.05, 12.0, 12.12])
    tracker = StageLatencyTracker(clock=lambda: next(timestamps))

    tracker.mark("last_voiced")
    tracker.mark("final_transcript")
    tracker.mark("first_token")
    tracker.mark("first_tts")
    tracker.mark("first_playback")
    tracker.mark("interruption_started")
    tracker.mark("silence_confirmed")

    metrics = tracker.metrics()
    assert metrics == {
        "stt_finalize_ms": 250.0,
        "llm_first_token_ms": 400.0,
        "tts_first_chunk_ms": 200.0,
        "playback_start_ms": 200.0,
        "end_to_end_response_ms": 1050.0,
        "interruption_to_silence_ms": 120.0,
    }
    snap = tracker.commit_turn()
    assert snap["turn_id"] == 1
    assert len(tracker.history) == 1

    tracker.start_turn()
    tracker.mark("last_voiced", explicit_sec=5.0)
    tracker.mark("final_transcript", explicit_sec=4.0)
    assert tracker.metrics()["stt_finalize_ms"] is None


def test_voice_config_defaults_to_en_in_and_builds_domain_keyterms() -> None:
    context = InterviewContext(
        candidate_name="Aarav Sharma",
        target_role="Backend Engineer",
        skills=["FastAPI", "PostgreSQL"],
    )
    session_cfg = SessionConfig(focus_topics=["Redis", "Rate Limiting"])

    default_cfg = _voice_config_from_metadata({}, context, session_cfg)
    assert default_cfg["language"] == "en-IN"
    assert default_cfg["speech_rate"] == 1.0
    assert default_cfg["tts_model"] == "deepgram/aura-2-thalia-en"
    keyterms = default_cfg["keyterms"]
    assert isinstance(keyterms, list)
    for currency in DEFAULT_CURRENCY_KEYTERMS:
        assert currency in keyterms
    assert "Aarav Sharma" in keyterms
    assert "Backend Engineer" in keyterms
    assert "FastAPI" in keyterms
    assert "Redis" in keyterms

    custom_cfg = _voice_config_from_metadata(
        {
            "config": {
                "locale": "en_gb",
                "speechRate": 2.4,
                "ttsModel": "deepgram/aura-2-asteria-en",
                "keyterms": ["UPI", "Microservices"],
            }
        },
        context,
        session_cfg,
    )
    assert custom_cfg["language"] == "en-GB"
    assert custom_cfg["speech_rate"] == 1.6
    assert custom_cfg["tts_model"] == "deepgram/aura-2-asteria-en"
    assert "UPI" in custom_cfg["keyterms"]

    fallback_cfg = _voice_config_from_metadata({"locale": "xx-ZZ"}, context, session_cfg)
    assert fallback_cfg["language"] == "en-IN"

    deduped = _build_voice_keyterms(context, ["fastapi"], ["INR", "a"])
    assert len({t.lower() for t in deduped}) == len(deduped)
    assert "a" not in deduped


def test_stt_and_tts_builders_fall_back_gracefully_on_adapter_type_error(monkeypatch) -> None:
    stt_calls: list[dict[str, object]] = []
    tts_calls: list[dict[str, object]] = []

    class FakeInference:
        @staticmethod
        def STT(model: str, **kwargs: object) -> dict[str, object]:
            stt_calls.append({"model": model, **kwargs})
            if "keyterms" in kwargs:
                raise TypeError("keyterms unsupported")
            return {"model": model, **kwargs}

        @staticmethod
        def TTS(model: str, **kwargs: object) -> dict[str, object]:
            tts_calls.append({"model": model, **kwargs})
            if "speed" in kwargs:
                raise TypeError("speed unsupported")
            return {"model": model, **kwargs}

    monkeypatch.setattr(livekit_worker, "inference", FakeInference)

    voice_cfg = {
        "language": "en-IN",
        "speech_rate": 1.15,
        "tts_model": "deepgram/aura-2-thalia-en",
        "keyterms": ["INR", "lakh"],
    }
    stt = _build_stt_instance(voice_cfg)
    tts = _build_tts_instance(voice_cfg)

    assert stt == {"model": "deepgram/nova-3", "language": "en-IN"}
    assert len(stt_calls) == 2
    assert tts == {"model": "deepgram/aura-2-thalia-en"}
    assert len(tts_calls) == 2
