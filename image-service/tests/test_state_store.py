import sys
from pathlib import Path

SERVICE_DIR = Path(__file__).resolve().parents[1]
if str(SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR))

import state_store


def test_memory_fallback_status_and_otp_lifecycle(monkeypatch):
    monkeypatch.delenv("REDIS_URL", raising=False)
    state_store._REDIS_CLIENT = None
    state_store._REDIS_INIT_DONE = False

    status = state_store.state_backend_status()
    assert status["backend"] == "memory"
    assert status["redis_configured"] is False

    email = "unit.otp@rnsit.test"
    state_store.otp_delete(email)
    assert state_store.otp_get(email) is None

    state_store.otp_set(email, {"hash": "abc", "exp": 9999999999, "attempts": 0}, 600)
    rec = state_store.otp_get(email)
    assert rec is not None and rec["hash"] == "abc"

    state_store.otp_delete(email)
    assert state_store.otp_get(email) is None


def test_memory_rate_limit_blocks_after_max_hits(monkeypatch):
    monkeypatch.delenv("REDIS_URL", raising=False)
    state_store._REDIS_CLIENT = None
    state_store._REDIS_INIT_DONE = False

    scope = "unit_test_rl"
    ip = "198.51.100.77"
    assert state_store.rate_limit_hit(scope, ip, 2, 60) == (True, 0)
    assert state_store.rate_limit_hit(scope, ip, 2, 60) == (True, 0)
    allowed, retry_after = state_store.rate_limit_hit(scope, ip, 2, 60)
    assert allowed is False
    assert retry_after >= 1
