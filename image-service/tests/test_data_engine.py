from fastapi.testclient import TestClient
from main import app

client = TestClient(app)


def test_disallowed_sensitive_tables_blocked():
    assert client.get("/api/db/user_credentials").status_code == 404
    assert client.get("/api/db/org_passkeys").status_code == 404
    assert client.get("/api/db/pg_shadow").status_code == 404


def test_readonly_view_rejects_writes():
    r = client.post("/api/db/public_organizations", json={"rows": {"name": "Fake"}})
    assert r.status_code == 404


def test_invalid_column_and_sql_injection_rejected():
    r = client.get("/api/db/public_organizations", params={"select": "id; DROP TABLE users"})
    assert r.status_code == 400
    r2 = client.get(
        "/api/db/public_organizations",
        params={"filters": '[{"col":"id","op":"sql","val":"1=1"}]'},
    )
    assert r2.status_code == 400


def test_unfiltered_update_and_delete_rejected():
    r = client.patch("/api/db/trees", json={"values": {"status": "dead"}, "filters": []})
    assert r.status_code == 422
    r2 = client.request("DELETE", "/api/db/trees", json={"filters": []})
    assert r2.status_code == 422


def test_rpc_requires_auth():
    r = client.post("/api/rpc/join_org_by_code", json={"p_join_code": "TEST-1234"})
    assert r.status_code == 401