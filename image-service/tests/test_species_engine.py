import io
import sys
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image

SERVICE_DIR = Path(__file__).resolve().parents[1]
if str(SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR))

import main  # noqa: E402
import species_engine  # noqa: E402


def _make_sample_jpeg(size=(320, 240)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, (34, 150, 48)).save(buf, format="JPEG", quality=85)
    return buf.getvalue()


def test_prepare_jpeg_fast_path_skips_reencode():
    raw = _make_sample_jpeg((640, 480))
    assert species_engine._prepare_jpeg(raw, max_side=1280) is raw


def test_parse_json_object_handles_fences_and_list():
    fenced = '```json\n{"is_plant": true, "common_name": "Neem", "confidence": 0.9}\n```'
    assert species_engine._parse_json_object(fenced)["common_name"] == "Neem"
    assert species_engine._parse_json_object('[{"is_plant": false}]')["is_plant"] is False


def test_unconfigured_keys_return_graceful_review(monkeypatch):
    monkeypatch.delenv("PLANTNET_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    res = species_engine.identify_species(_make_sample_jpeg())
    assert res["is_plant"] is True
    assert res["species_source"] == "unconfigured"
    assert res["needs_species_review"] is True


def test_gemini_rejects_non_plant_when_plantnet_weak(monkeypatch):
    monkeypatch.setenv("PLANTNET_API_KEY", "test-pn")
    monkeypatch.setenv("GEMINI_API_KEY", "test-gm")
    monkeypatch.setattr(
        species_engine,
        "_call_plantnet",
        lambda _b, _k: {"ok": True, "is_plant": False, "score": 0.0},
    )
    monkeypatch.setattr(
        species_engine,
        "_call_gemini",
        lambda _b, _k: {
            "ok": True,
            "is_plant": False,
            "score": 0.92,
            "object_seen": "green plastic bottle",
        },
    )
    res = species_engine.identify_species(_make_sample_jpeg())
    assert res["is_plant"] is False
    assert res["species_source"] == "gemini_reject"
    assert "green plastic bottle" in res["rejection_reason"]


def test_genus_consensus_boosts_confidence(monkeypatch):
    monkeypatch.setenv("PLANTNET_API_KEY", "test-pn")
    monkeypatch.setenv("GEMINI_API_KEY", "test-gm")
    monkeypatch.setattr(
        species_engine,
        "_call_plantnet",
        lambda _b, _k: {
            "ok": True,
            "is_plant": True,
            "common_name": "Margosa",
            "scientific_name": "Azadirachta indica",
            "score": 0.82,
        },
    )
    monkeypatch.setattr(
        species_engine,
        "_call_gemini",
        lambda _b, _k: {
            "ok": True,
            "is_plant": True,
            "common_name": "Neem",
            "scientific_name": "Azadirachta indica",
            "score": 0.86,
            "is_authentic_outdoor_sapling": True,
            "contains_people": False,
        },
    )
    res = species_engine.identify_species(_make_sample_jpeg())
    assert res["species_source"] == "consensus"
    assert res["species_common"] == "Neem"
    assert res["species_scientific"] == "Azadirachta indica"
    assert res["species_confidence"] == 0.94
    assert res["needs_species_review"] is False


def test_plantnet_confident_match_wins_when_gemini_fails(monkeypatch):
    monkeypatch.setenv("PLANTNET_API_KEY", "test-pn")
    monkeypatch.setenv("GEMINI_API_KEY", "test-gm")
    monkeypatch.setattr(
        species_engine,
        "_call_plantnet",
        lambda _b, _k: {
            "ok": True,
            "is_plant": True,
            "common_name": "Indian Beech",
            "scientific_name": "Pongamia pinnata",
            "score": 0.61,
        },
    )
    monkeypatch.setattr(
        species_engine,
        "_call_gemini",
        lambda _b, _k: {"ok": False, "reason": "timeout"},
    )
    res = species_engine.identify_species(_make_sample_jpeg())
    assert res["species_source"] == "plantnet"
    assert res["species_scientific"] == "Pongamia pinnata"
    assert res["needs_species_review"] is False


def test_gemini_handles_young_sapling_when_plantnet_low(monkeypatch):
    monkeypatch.setenv("PLANTNET_API_KEY", "test-pn")
    monkeypatch.setenv("GEMINI_API_KEY", "test-gm")
    monkeypatch.setattr(
        species_engine,
        "_call_plantnet",
        lambda _b, _k: {
            "ok": True,
            "is_plant": True,
            "common_name": "Unknown",
            "scientific_name": "Ficus sp.",
            "score": 0.12,
        },
    )
    monkeypatch.setattr(
        species_engine,
        "_call_gemini",
        lambda _b, _k: {
            "ok": True,
            "is_plant": True,
            "common_name": "Peepal",
            "scientific_name": "Ficus religiosa",
            "score": 0.58,
            "is_authentic_outdoor_sapling": True,
            "contains_people": False,
        },
    )
    # Same genus hits consensus; test a different genus so Gemini fallback branch executes
    monkeypatch.setattr(
        species_engine,
        "_call_plantnet",
        lambda _b, _k: {"ok": True, "is_plant": False, "score": 0.0},
    )
    res = species_engine.identify_species(_make_sample_jpeg())
    assert res["species_source"] == "gemini"
    assert res["species_common"] == "Peepal"
    assert res["needs_species_review"] is True  # score 0.58 < 0.65


def test_both_engines_timeout_graceful_fallback(monkeypatch):
    monkeypatch.setenv("PLANTNET_API_KEY", "test-pn")
    monkeypatch.setenv("GEMINI_API_KEY", "test-gm")
    monkeypatch.setattr(species_engine, "_call_plantnet", lambda _b, _k: {"ok": False, "reason": "timeout"})
    monkeypatch.setattr(species_engine, "_call_gemini", lambda _b, _k: {"ok": False, "reason": "quota"})
    res = species_engine.identify_species(_make_sample_jpeg())
    assert res["is_plant"] is True
    assert res["species_source"] == "fallback"
    assert res["needs_species_review"] is True


def test_health_endpoint(monkeypatch):
    monkeypatch.setenv("PLANTNET_API_KEY", "x")
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    client = TestClient(main.app)
    res = client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["species_engines"] == {"plantnet": True, "gemini": False}
