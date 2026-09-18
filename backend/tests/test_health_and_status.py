"""
Backend API tests for SuriRent Kiosk deployment hardening.
Tests:
- GET /health         -> root-level health (deployment probe)
- GET /api/           -> Hello World
- GET /api/status     -> list of status checks
- POST /api/status    -> create status check (persists in Mongo)
"""
import os
import pytest
import requests

BASE_URL = os.environ.get("EXPO_PUBLIC_BACKEND_URL", "").rstrip("/")
if not BASE_URL:
    # Fallback to the frontend .env value already used in this environment
    BASE_URL = "https://kiosk-launcher-5.preview.emergentagent.com"

# /health lives at the ROOT of the FastAPI app (no /api prefix).
# The Kubernetes ingress only routes /api/* to the backend service; every other
# path is served by the Expo frontend. Deployment/runtime probes therefore hit
# the backend service directly (localhost:8001), which is what we test here.
BACKEND_INTERNAL_URL = os.environ.get("BACKEND_INTERNAL_URL", "http://localhost:8001").rstrip("/")


@pytest.fixture(scope="module")
def api_client():
    session = requests.Session()
    session.headers.update({"Content-Type": "application/json"})
    yield session
    session.close()


# ---------- /health (root-level, no /api prefix) ----------
class TestHealth:
    def test_health_internal_returns_200_and_status_ok(self, api_client):
        """Deployment probe target: backend service directly on :8001."""
        r = api_client.get(f"{BACKEND_INTERNAL_URL}/health", timeout=15)
        assert r.status_code == 200, f"Expected 200, got {r.status_code}: {r.text}"
        assert r.headers.get("content-type", "").startswith("application/json"), \
            f"Expected JSON, got {r.headers.get('content-type')}"
        data = r.json()
        assert isinstance(data, dict)
        assert data.get("status") == "ok", f"Unexpected body: {data}"

    def test_health_external_ingress_note(self, api_client):
        """
        NOTE: /health is NOT reachable via the public preview URL because the
        ingress only routes /api/* to the backend. Requests to
        {EXPO_PUBLIC_BACKEND_URL}/health are served by the Expo frontend (HTML).
        This test just documents that behavior for the main agent.
        """
        r = api_client.get(f"{BASE_URL}/health", timeout=15)
        assert r.status_code == 200
        ctype = r.headers.get("content-type", "")
        # Not a hard failure; just make the ingress routing behavior explicit.
        assert "html" in ctype or "json" in ctype


# ---------- /api/ ----------
class TestApiRoot:
    def test_api_root_returns_hello_world(self, api_client):
        r = api_client.get(f"{BASE_URL}/api/", timeout=15)
        assert r.status_code == 200
        data = r.json()
        assert isinstance(data, dict)
        assert "message" in data
        assert data["message"] == "Hello World"


# ---------- /api/status ----------
class TestStatus:
    def test_get_status_returns_list(self, api_client):
        r = api_client.get(f"{BASE_URL}/api/status", timeout=15)
        assert r.status_code == 200
        data = r.json()
        assert isinstance(data, list), f"Expected list, got {type(data)}"

    def test_post_status_creates_and_persists(self, api_client):
        payload = {"client_name": "TEST_pytest_client"}
        r = api_client.post(f"{BASE_URL}/api/status", json=payload, timeout=15)
        assert r.status_code == 200, f"POST /api/status failed: {r.status_code} {r.text}"
        obj = r.json()
        assert isinstance(obj, dict)
        assert "id" in obj and obj["id"], "id missing/empty"
        assert obj.get("client_name") == payload["client_name"]
        assert "timestamp" in obj

        # Verify persistence via GET
        r2 = api_client.get(f"{BASE_URL}/api/status", timeout=15)
        assert r2.status_code == 200
        items = r2.json()
        assert any(it.get("id") == obj["id"] for it in items), \
            "Newly created status check not found in GET /api/status"

    def test_post_status_missing_field_returns_422(self, api_client):
        r = api_client.post(f"{BASE_URL}/api/status", json={}, timeout=15)
        assert r.status_code == 422, f"Expected 422 for missing client_name, got {r.status_code}"
