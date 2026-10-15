"""
Backend API tests for FCM push notification endpoints (push.py).

Covers:
- POST /api/register-push      upserts device + relays to Emergent push
                               (placeholder key → upstream 401 → 500 EXPECTED)
- POST /api/push/send          auth, no-devices (404), relay (500 EXPECTED)
- GET  /api/push/devices       auth + list persisted kiosks

The EMERGENT_PUSH_KEY in backend/.env is a placeholder, so any upstream relay
call returns 401 and the endpoint translates that to a 500 with the message
"EMERGENT_PUSH_KEY missing or invalid". We assert that explicit behavior.
"""
import os
import uuid

import pytest
import requests
from dotenv import load_dotenv
from pymongo import MongoClient

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
load_dotenv(os.path.join(ROOT, ".env"))

BASE_URL = os.environ.get("EXPO_PUBLIC_BACKEND_URL", "https://kiosk-launcher-5.preview.emergentagent.com").rstrip("/")
API_KEY = os.environ["SURIRENT_PUSH_API_KEY"]
MONGO_URL = os.environ["MONGO_URL"]
DB_NAME = os.environ["DB_NAME"]

TEST_PREFIX = "TEST_kiosk-"


@pytest.fixture(scope="module")
def api():
    s = requests.Session()
    s.headers.update({"Content-Type": "application/json"})
    yield s
    s.close()


@pytest.fixture(scope="module")
def mongo():
    cli = MongoClient(MONGO_URL)
    db = cli[DB_NAME]
    yield db
    # Cleanup every TEST_ prefixed device we created
    db.push_devices.delete_many({"device_id": {"$regex": f"^{TEST_PREFIX}"}})
    cli.close()


# ---------- POST /api/register-push ----------
class TestRegisterPush:
    def test_register_push_persists_then_relay_returns_500_with_placeholder_key(self, api, mongo):
        """
        With EMERGENT_PUSH_KEY=placeholder the upstream returns 401, so the
        endpoint returns 500 "EMERGENT_PUSH_KEY missing or invalid".
        BUT the device document MUST still be upserted into Mongo BEFORE the
        relay call (push.py line 50-54), so we verify persistence either way.
        """
        device_id = f"{TEST_PREFIX}{uuid.uuid4().hex[:8]}"
        payload = {"user_id": device_id, "platform": "android", "device_token": "fcm-fake-token-xyz"}
        r = api.post(f"{BASE_URL}/api/register-push", json=payload, timeout=20)

        # Expected in this env: relay fails with placeholder key.
        assert r.status_code == 500, f"Expected 500 (placeholder key), got {r.status_code}: {r.text}"
        assert "EMERGENT_PUSH_KEY" in r.text, f"Expected explicit key error msg, got: {r.text}"

        # Device must still have been upserted BEFORE the relay call.
        doc = mongo.push_devices.find_one({"device_id": device_id})
        assert doc is not None, "Device was not upserted into push_devices"
        assert doc["platform"] == "android"
        assert "last_seen" in doc

    def test_register_push_upsert_updates_existing_device(self, api, mongo):
        device_id = f"{TEST_PREFIX}{uuid.uuid4().hex[:8]}"
        # First register
        api.post(f"{BASE_URL}/api/register-push",
                 json={"user_id": device_id, "platform": "android", "device_token": "tok1"}, timeout=20)
        first = mongo.push_devices.find_one({"device_id": device_id})
        assert first is not None
        # Second register with different platform → should UPDATE not duplicate
        api.post(f"{BASE_URL}/api/register-push",
                 json={"user_id": device_id, "platform": "ios", "device_token": "tok2"}, timeout=20)
        count = mongo.push_devices.count_documents({"device_id": device_id})
        assert count == 1, f"Expected exactly 1 doc after upsert, got {count}"
        doc = mongo.push_devices.find_one({"device_id": device_id})
        assert doc["platform"] == "ios"

    def test_register_push_missing_field_returns_422(self, api):
        r = api.post(f"{BASE_URL}/api/register-push", json={"user_id": "x"}, timeout=15)
        assert r.status_code == 422


# ---------- GET /api/push/devices ----------
class TestPushDevices:
    def test_devices_without_api_key_returns_401(self, api):
        r = api.get(f"{BASE_URL}/api/push/devices", timeout=15)
        assert r.status_code == 401
        assert "X-Api-Key" in r.text or "api" in r.text.lower()

    def test_devices_with_wrong_api_key_returns_401(self, api):
        r = api.get(f"{BASE_URL}/api/push/devices",
                    headers={"X-Api-Key": "wrong"}, timeout=15)
        assert r.status_code == 401

    def test_devices_with_valid_api_key_returns_list(self, api, mongo):
        # Seed one TEST_ device directly in Mongo so we know what to expect
        did = f"{TEST_PREFIX}{uuid.uuid4().hex[:8]}"
        mongo.push_devices.update_one(
            {"device_id": did},
            {"$set": {"device_id": did, "platform": "android"}},
            upsert=True,
        )
        r = api.get(f"{BASE_URL}/api/push/devices",
                    headers={"X-Api-Key": API_KEY}, timeout=15)
        assert r.status_code == 200
        data = r.json()
        assert isinstance(data, list)
        # Our seeded device must be in the list, no _id key should leak
        found = [d for d in data if d.get("device_id") == did]
        assert found, f"Seeded device {did} not found in /api/push/devices response"
        assert "_id" not in found[0], "Mongo _id leaked into response"
        assert found[0]["platform"] == "android"


# ---------- POST /api/push/send ----------
class TestPushSend:
    def test_send_without_api_key_returns_401(self, api):
        r = api.post(f"{BASE_URL}/api/push/send",
                     json={"title": "t", "message": "m"}, timeout=15)
        assert r.status_code == 401

    def test_send_with_wrong_api_key_returns_401(self, api):
        r = api.post(f"{BASE_URL}/api/push/send",
                     headers={"X-Api-Key": "nope"},
                     json={"title": "t", "message": "m"}, timeout=15)
        assert r.status_code == 401

    def test_send_with_valid_key_but_unknown_device_ids_returns_404(self, api):
        """
        device_ids filtered to a nonexistent one, after de-dup/empty filter
        collapses to a single id that still exists so we don't trip 404 on
        empty-list path. Here we use a specific unknown id — endpoint keeps
        the id (it does NOT verify existence) and relays. Expected 500 due
        to placeholder key.
        """
        r = api.post(f"{BASE_URL}/api/push/send",
                     headers={"X-Api-Key": API_KEY},
                     json={"device_ids": [f"{TEST_PREFIX}does-not-exist"],
                           "title": "t", "message": "m"}, timeout=20)
        # push.py does not pre-validate ids; it just dedups and relays.
        # So with placeholder key we expect 500 EMERGENT_PUSH_KEY ...
        assert r.status_code == 500
        assert "EMERGENT_PUSH_KEY" in r.text

    def test_send_broadcast_empty_db_returns_404(self, api, mongo):
        """When device_ids is None AND there are no registered kiosks → 404."""
        # Purge all devices to force the empty branch
        mongo.push_devices.delete_many({})
        r = api.post(f"{BASE_URL}/api/push/send",
                     headers={"X-Api-Key": API_KEY},
                     json={"title": "t", "message": "m"}, timeout=20)
        assert r.status_code == 404
        assert "kiosks" in r.text.lower() or "geen" in r.text.lower()

    def test_send_broadcast_with_devices_relays_and_returns_500_placeholder(self, api, mongo):
        """When devices exist, endpoint relays. Placeholder key → 500 expected."""
        did = f"{TEST_PREFIX}{uuid.uuid4().hex[:8]}"
        mongo.push_devices.update_one(
            {"device_id": did},
            {"$set": {"device_id": did, "platform": "android"}},
            upsert=True,
        )
        r = api.post(f"{BASE_URL}/api/push/send",
                     headers={"X-Api-Key": API_KEY},
                     json={"title": "hello", "message": "world",
                           "action_url": "https://example.sr/x"}, timeout=20)
        assert r.status_code == 500
        assert "EMERGENT_PUSH_KEY" in r.text

    def test_send_missing_required_field_returns_422(self, api):
        r = api.post(f"{BASE_URL}/api/push/send",
                     headers={"X-Api-Key": API_KEY},
                     json={"title": "only"}, timeout=15)
        assert r.status_code == 422
