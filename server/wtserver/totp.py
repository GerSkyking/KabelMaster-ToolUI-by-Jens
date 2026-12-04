"""Zeitbasierte Einmalcodes (TOTP, RFC 6238) für die Zwei-Faktor-Anmeldung, nur mit der Standardbibliothek."""
from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import struct
import time
from urllib.parse import quote

STEP = 30
DIGITS = 6


def new_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).decode().rstrip("=")


def code_at(secret: str, counter: int) -> str:
    key = base64.b32decode(secret + "=" * (-len(secret) % 8), casefold=True)
    digest = hmac.new(key, struct.pack("!Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    number = struct.unpack("!I", digest[offset:offset + 4])[0] & 0x7FFFFFFF
    return str(number % 10 ** DIGITS).zfill(DIGITS)


def verify(secret: str, code: str, last: int = 0, now: float | None = None) -> int | None:
    """Zähler des passenden Zeitfensters (± 30 s) oder None. Bereits benutzte Fenster (<= last) gelten nicht mehr."""
    code = "".join(code.split())
    current = int((time.time() if now is None else now) // STEP)
    for counter in (current - 1, current, current + 1):
        if counter > last and hmac.compare_digest(code_at(secret, counter).encode(), code.encode()):
            return counter
    return None


def uri(secret: str, account: str, issuer: str = "UW Kabel-Master") -> str:
    return (f"otpauth://totp/{quote(issuer)}:{quote(account)}?secret={secret}&issuer={quote(issuer)}"
            f"&algorithm=SHA1&digits={DIGITS}&period={STEP}")


def recovery_codes(count: int = 8) -> list[str]:
    return [f"{secrets.token_hex(3)}-{secrets.token_hex(3)}" for _ in range(count)]
