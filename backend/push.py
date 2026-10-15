"""Push notifications for the kiosk APKs (Emergent managed push relay → FCM).

- POST /api/register-push   (APK)       {user_id: kiosk device id, platform, device_token}
- POST /api/push/send       (SuriRent)  header X-Api-Key: SURIRENT_PUSH_API_KEY
                                        {device_ids: [...] | null (= all), title, message, action_url?}
- GET  /api/push/devices    (SuriRent)  header X-Api-Key → registered kiosks
"""
import asyncio
import logging
import os
from datetime import datetime, timezone
from typing import List, Optional

import httpx
from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel

logger = logging.getLogger(__name__)

PUSH_BASE_URL = "https://integrations.emergentagent.com"
PUSH_KEY = os.environ.get("EMERGENT_PUSH_KEY", "placeholder")

_client = httpx.AsyncClient(base_url=PUSH_BASE_URL, headers={"X-Push-Key": PUSH_KEY}, timeout=10.0)

router = APIRouter(prefix="/api")
db = None  # set by server.py


class RegisterPushBody(BaseModel):
    user_id: str
    platform: str  # "android" | "ios"
    device_token: str


class SendPushBody(BaseModel):
    device_ids: Optional[List[str]] = None  # None = all registered kiosks
    title: str
    message: str
    action_url: Optional[str] = None


def _check_api_key(key: Optional[str]):
    expected = os.environ.get("SURIRENT_PUSH_API_KEY")
    if not expected or key != expected:
        raise HTTPException(401, "Ongeldige X-Api-Key")


@router.post("/register-push", status_code=201)
async def register_push(body: RegisterPushBody):
    await db.push_devices.update_one(
        {"device_id": body.user_id},
        {"$set": {"device_id": body.user_id, "platform": body.platform, "last_seen": datetime.now(timezone.utc)}},
        upsert=True,
    )
    resp = await _client.post("/api/v1/push/users/register", json=body.model_dump())
    if resp.status_code == 401:
        raise HTTPException(500, "EMERGENT_PUSH_KEY missing or invalid")
    if resp.status_code >= 500:
        raise HTTPException(502, "Push provider unavailable")
    resp.raise_for_status()
    return {"status": "registered"}


async def send_push(recipients: List[str], data: dict, idempotency_key: Optional[str] = None, _attempt: int = 0) -> None:
    if not recipients:
        return
    if len(recipients) > 100:
        raise ValueError("max 100 recipients per /trigger call; chunk before sending")
    if "title" not in data or "message" not in data:
        raise ValueError("data must include title and message")
    payload: dict = {"recipients": recipients, "data": data}
    if idempotency_key:
        payload["$idempotency_key"] = idempotency_key
    resp = await _client.post("/api/v1/push/trigger", json=payload)
    if resp.status_code == 401:
        raise HTTPException(500, "EMERGENT_PUSH_KEY missing or invalid")
    code = resp.json().get("code", "") if resp.headers.get("content-type", "").startswith("application/json") else ""
    if code == "idempotency_key_in_progress" and idempotency_key and _attempt < 3:
        await asyncio.sleep(3)
        return await send_push(recipients, data, idempotency_key=idempotency_key, _attempt=_attempt + 1)
    if code in ("insufficient_credits", "integration_disabled", "daily_limit_reached"):
        logger.warning(f"Push paused: {code} ({resp.status_code}): {resp.json().get('message', '')}")
        raise HTTPException(402, f"Push gepauzeerd: {code}")
    if resp.status_code >= 500:
        raise HTTPException(502, "Push provider unavailable")
    resp.raise_for_status()


@router.post("/push/send")
async def push_send(body: SendPushBody, x_api_key: Optional[str] = Header(None)):
    _check_api_key(x_api_key)
    ids = body.device_ids
    if ids is None:
        ids = [d["device_id"] async for d in db.push_devices.find({}, {"device_id": 1})]
    ids = list(dict.fromkeys(i for i in ids if i))
    if not ids:
        raise HTTPException(404, "Geen kiosks geregistreerd")
    data = {"title": body.title, "message": body.message}
    if body.action_url:
        data["action_url"] = body.action_url
    for i in range(0, len(ids), 100):
        await send_push(ids[i:i + 100], data)
    return {"status": "sent", "recipients": len(ids)}


@router.get("/push/devices")
async def push_devices(x_api_key: Optional[str] = Header(None)):
    _check_api_key(x_api_key)
    return [
        {"device_id": d["device_id"], "platform": d.get("platform"), "last_seen": d.get("last_seen")}
        async for d in db.push_devices.find({}, {"_id": 0}).sort("last_seen", -1)
    ]
