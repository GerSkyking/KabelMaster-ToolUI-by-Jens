"""Benachrichtigungen an installierte Apps (Web Push, RFC 8030/8291/8292) - ohne Zusatzbibliothek.

Die Schlüssel dieses Servers (VAPID) entstehen beim ersten Gebrauch und liegen in der Datenbank. Gesendet wird nur an
die bekannten Push-Dienste der Browser-Hersteller; der Inhalt ist für diese verschlüsselt und nicht lesbar."""
from __future__ import annotations

import base64
import json
import logging
import os
import struct
import time
from urllib.parse import urlsplit

import httpx
import jwt
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from wtserver import store
from wtserver.config import Settings, get_settings
from wtserver.db import SessionLocal
from wtserver.models import PushSubscription

log = logging.getLogger("wtserver.push")
KEY = "vapid"
SERVICES = ("fcm.googleapis.com", "updates.push.services.mozilla.com", ".push.apple.com", ".notify.windows.com")


def b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def allowed_endpoint(url: str) -> bool:
    if not url.isascii() or any(c <= " " or c == "\x7f" for c in url):
        return False
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    return parts.scheme == "https" and parts.port in (None, 443) and any(
        host.endswith(s) if s.startswith(".") else host == s for s in SERVICES)


def _public_bytes(key: ec.EllipticCurvePublicKey) -> bytes:
    return key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)


def vapid_keys(db: Session, settings: Settings) -> tuple[ec.EllipticCurvePrivateKey, str]:
    """(privater Schlüssel, öffentlicher Schlüssel als base64url für den Browser)."""
    saved = store.get(db, KEY)
    pem = store.decrypt(settings, saved["private"]) if saved else ""
    if pem:
        return serialization.load_pem_private_key(pem.encode(), password=None), saved["public"]
    private = ec.generate_private_key(ec.SECP256R1())
    pem = private.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                serialization.NoEncryption()).decode()
    public = b64(_public_bytes(private.public_key()))
    store.put(db, KEY, {"private": store.encrypt(settings, pem), "public": public})
    db.commit()
    return private, public


def _hkdf(salt: bytes, secret: bytes, info: bytes, length: int) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=length, salt=salt, info=info).derive(secret)


def encrypt(payload: bytes, p256dh: str, auth: str, sender: ec.EllipticCurvePrivateKey | None = None,
            salt: bytes | None = None) -> bytes:
    """Nachricht für ein Gerät verschlüsseln (aes128gcm). ``sender``/``salt`` nur für Tests vorgebbar."""
    receiver = unb64(p256dh)
    receiver_key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), receiver)
    sender = sender or ec.generate_private_key(ec.SECP256R1())
    salt = salt or os.urandom(16)
    sender_public = _public_bytes(sender.public_key())
    shared = sender.exchange(ec.ECDH(), receiver_key)
    ikm = _hkdf(unb64(auth), shared, b"WebPush: info\x00" + receiver + sender_public, 32)
    key = _hkdf(salt, ikm, b"Content-Encoding: aes128gcm\x00", 16)
    nonce = _hkdf(salt, ikm, b"Content-Encoding: nonce\x00", 12)
    sealed = AESGCM(key).encrypt(nonce, payload + b"\x02", None)
    return salt + struct.pack("!IB", 4096, len(sender_public)) + sender_public + sealed


def _headers(endpoint: str, private: ec.EllipticCurvePrivateKey, public: str, settings: Settings) -> dict[str, str]:
    parts = urlsplit(endpoint)
    subject = settings.base_url if settings.base_url.startswith("https://") else "mailto:admin@localhost"
    token = jwt.encode({"aud": f"{parts.scheme}://{parts.netloc}", "exp": int(time.time()) + 12 * 3600,
                        "sub": subject}, private, algorithm="ES256")
    return {"Authorization": f"vapid t={token}, k={public}", "Content-Encoding": "aes128gcm", "TTL": "86400",
            "Content-Type": "application/octet-stream"}


def send(db: Session, settings: Settings, user_ids: list[int], title: str, body: str, url: str = "/") -> int:
    """An alle Geräte der Benutzer senden; abgemeldete Geräte werden entfernt. Liefert die Zahl der Zustellungen."""
    subs = list(db.scalars(select(PushSubscription).where(PushSubscription.user_id.in_(user_ids))))
    if not subs:
        return 0
    private, public = vapid_keys(db, settings)
    payload = json.dumps({"title": title[:120], "body": body[:300], "url": url}, ensure_ascii=False).encode()
    sent, gone = 0, []
    with httpx.Client(timeout=10) as client:
        for sub in subs:
            if not allowed_endpoint(sub.endpoint):
                continue
            try:
                response = client.post(sub.endpoint, content=encrypt(payload, sub.p256dh, sub.auth),
                                       headers=_headers(sub.endpoint, private, public, settings))
            except Exception as exc:  # noqa: BLE001 - ein defektes Abo darf die anderen nicht aufhalten
                log.warning("Benachrichtigung nicht zugestellt: %s", exc)
                continue
            if response.status_code in (404, 410):
                gone.append(sub.id)
            elif response.status_code < 300:
                sent += 1
            else:
                log.warning("Push-Dienst antwortet mit %s", response.status_code)
    if gone:
        db.execute(delete(PushSubscription).where(PushSubscription.id.in_(gone)))
        db.commit()
    return sent


def notify(user_ids: list[int], title: str, body: str, url: str = "/") -> None:
    """Für Hintergrundaufgaben: eigene Datenbanksitzung, Fehler stören den Auslöser nicht."""
    try:
        with SessionLocal() as db:
            send(db, get_settings(), user_ids, title, body, url)
    except Exception:  # noqa: BLE001
        log.exception("Benachrichtigung fehlgeschlagen")
