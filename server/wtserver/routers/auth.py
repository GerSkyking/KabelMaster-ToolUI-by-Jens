"""Anmeldung: lokal, LDAP, OpenID Connect und generisches OAuth2 - alle gleichzeitig nutzbar."""
from __future__ import annotations

import logging

from authlib.integrations.starlette_client import OAuth, OAuthError
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from wtserver import audit, ldap_auth, store, totp, two_factor
from wtserver.accounts import provision_external
from wtserver.config import Settings, get_settings
from wtserver.db import get_db
from wtserver.models import User, UserSession, utcnow
from wtserver.security import (
    COOKIE_NAME,
    create_session_token,
    current_user,
    decode_session,
    end_sessions,
    find_user_by_name,
    hash_password,
    sha256,
    start_session,
    throttle,
    verify_password,
)

log = logging.getLogger("wtserver.auth")
router = APIRouter(prefix="/api/auth", tags=["auth"])
oauth = OAuth()
_registered = False


def register_oauth_clients(settings: Settings) -> None:
    global _registered
    if _registered:
        return
    _registered = True
    if settings.oidc_enabled:
        oauth.register(
            "oidc",
            server_metadata_url=f"{settings.oidc_issuer.rstrip('/')}/.well-known/openid-configuration",
            client_id=settings.oidc_client_id,
            client_secret=settings.oidc_client_secret,
            client_kwargs={"scope": settings.oidc_scopes},
        )
    if settings.oauth2_enabled:
        oauth.register(
            "oauth2",
            authorize_url=settings.oauth2_authorize_url,
            access_token_url=settings.oauth2_token_url,
            client_id=settings.oauth2_client_id,
            client_secret=settings.oauth2_client_secret,
            client_kwargs={"scope": settings.oauth2_scopes},
        )


def user_payload(user: User) -> dict:
    return {
        "id": user.id,
        "username": user.username,
        "display_name": user.display_name or user.username,
        "email": user.email,
        "role": user.role,
        "provider": user.provider,
        "totp": bool(user.totp_enabled),
    }


def set_session_cookie(response: Response, user: User, settings: Settings, session_id: str = "") -> None:
    response.set_cookie(
        COOKIE_NAME,
        create_session_token(user, settings, session_id),
        max_age=settings.session_hours * 3600,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/",
    )


class LoginBody(BaseModel):
    username: str
    password: str
    code: str = ""  # Zwei-Faktor-Code oder Wiederherstellungscode


class CodeBody(BaseModel):
    code: str


class SetupBody(BaseModel):
    password: str = ""


class PasswordBody(BaseModel):
    current_password: str
    new_password: str


@router.get("/config")
def auth_config(settings: Settings = Depends(get_settings)) -> dict:
    """Welche Anmeldearten das Login-Formular anbieten soll."""
    return {
        "local": settings.local_login_enabled,
        "ldap": settings.ldap_enabled,
        "oidc": settings.oidc_name if settings.oidc_enabled else None,
        "oauth2": settings.oauth2_name if settings.oauth2_enabled else None,
    }


@router.post("/login")
def login(
    body: LoginBody,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict:
    ip = audit.client_ip(request)
    username = body.username.strip()
    if throttle.blocked(ip, username):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Zu viele Fehlversuche. Bitte später erneut versuchen.")

    user: User | None = None
    local = find_user_by_name(db, username, "local")  # Groß-/Kleinschreibung egal
    if local is not None and settings.local_login_enabled and verify_password(body.password, local.password_hash):
        user = local
    elif local is None and settings.ldap_enabled:
        identity = ldap_auth.authenticate(settings, username, body.password)
        if identity is not None:
            user = provision_external(
                db, settings, "ldap", identity.dn, identity.username, identity.email,
                identity.display_name, identity.is_admin if settings.ldap_admin_group_dn else None,
            )

    if user is None or not user.is_active:
        throttle.fail(ip, username)
        audit.record(db, request, "login_failed", username=username)
        db.commit()
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Benutzername oder Passwort falsch.")

    if user.totp_enabled:
        if not body.code.strip():
            db.commit()
            return {"totp_required": True}  # Passwort stimmt, es fehlt der Code - noch keine Sitzung
        if not two_factor.check(user, body.code, settings):
            throttle.fail(ip, username)
            audit.record(db, request, "login_failed", user, detail={"reason": "totp"})
            db.commit()
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Der Code ist falsch oder abgelaufen.")

    throttle.reset(ip, username)
    user.last_login_at = utcnow()
    audit.record(db, request, "login", user, detail={"provider": user.provider})
    db.commit()
    set_session_cookie(response, user, settings, _new_device(db, request, user, settings))
    return user_payload(user)


def _new_device(db: Session, request: Request, user: User, settings: Settings) -> str:
    return start_session(db, user, settings, request.headers.get("user-agent", ""), audit.client_ip(request))


@router.post("/logout")
def logout(request: Request, response: Response, db: Session = Depends(get_db),
           settings: Settings = Depends(get_settings)) -> dict:
    session = decode_session(request.cookies.get(COOKIE_NAME, ""), settings)
    entry = db.get(UserSession, session[2]) if session and session[2] else None
    if entry is not None:
        db.delete(entry)
        db.commit()
    response.delete_cookie(COOKIE_NAME, path="/")
    return {"ok": True}


@router.get("/me")
def me(request: Request, response: Response, user: User = Depends(current_user), db: Session = Depends(get_db),
       settings: Settings = Depends(get_settings)) -> dict:
    if getattr(request.state, "auth_method", "") == "session":
        if not request.state.session_id:  # ältere Sitzung: ab jetzt in der Geräteliste
            request.state.session_id = _new_device(db, request, user, settings)
        set_session_cookie(response, user, settings, request.state.session_id)  # beim App-Start immer frisch ausstellen
        request.state.session_refreshed = True
    return user_payload(user)


@router.post("/password")
def change_password(
    body: PasswordBody,
    request: Request,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict:
    if user.provider != "local":
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Das Passwort wird beim externen Anbieter verwaltet.")
    if not verify_password(body.current_password, user.password_hash):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Aktuelles Passwort falsch.")
    if len(body.new_password) < 10:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Das neue Passwort muss mindestens 10 Zeichen lang sein.")
    user.password_hash = hash_password(body.new_password)
    if getattr(request.state, "auth_method", "") == "session":
        end_sessions(db, user, keep=getattr(request.state, "session_id", ""))
    else:
        end_sessions(db, user)
    audit.record(db, request, "password_changed", user)
    db.commit()
    return {"ok": True}


# ---- Zwei-Faktor-Anmeldung (für Konten, die sich hier mit Passwort anmelden) ----

def _password_account(request: Request, user: User) -> None:
    if getattr(request.state, "auth_method", "") != "session":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Das geht nur angemeldet in der App.")
    if user.provider not in ("local", "ldap"):
        raise HTTPException(400, "Die Zwei-Faktor-Anmeldung richtest du beim Anmeldedienst ein.")


def _password_ok(user: User, password: str, settings: Settings) -> bool:
    if user.provider == "local":
        return verify_password(password, user.password_hash)
    identity = ldap_auth.authenticate(settings, user.username, password)
    return identity is not None and identity.dn == user.external_id


@router.post("/2fa/setup")
def totp_setup(request: Request, body: SetupBody | None = None, user: User = Depends(current_user),
               db: Session = Depends(get_db), settings: Settings = Depends(get_settings)) -> dict:
    _password_account(request, user)
    if user.totp_enabled:
        raise HTTPException(409, "Die Zwei-Faktor-Anmeldung ist schon eingerichtet.")
    # eine offene Sitzung allein reicht nicht, um das Konto an ein fremdes Handy zu binden
    ip = audit.client_ip(request)
    if throttle.blocked(ip, user.username):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Zu viele Fehlversuche. Bitte später erneut versuchen.")
    if not _password_ok(user, body.password if body else "", settings):
        throttle.fail(ip, user.username)
        raise HTTPException(400, "Das Passwort ist falsch.")
    secret = totp.new_secret()
    user.totp_secret, user.totp_last = store.encrypt(settings, secret), 0
    db.commit()
    return {"secret": secret, "uri": totp.uri(secret, user.username)}


@router.post("/2fa/enable")
def totp_enable(body: CodeBody, request: Request, user: User = Depends(current_user), db: Session = Depends(get_db),
                settings: Settings = Depends(get_settings)) -> dict:
    _password_account(request, user)
    secret = store.decrypt(settings, user.totp_secret)
    counter = totp.verify(secret, body.code) if secret and not user.totp_enabled else None
    if counter is None:
        raise HTTPException(400, "Der Code passt nicht. Stimmt die Uhrzeit auf dem Handy?")
    codes = totp.recovery_codes()
    user.totp_enabled, user.totp_last = True, counter
    user.totp_recovery = [sha256(c) for c in codes]
    audit.record(db, request, "totp_enabled", user)
    db.commit()
    return {"recovery_codes": codes}  # nur jetzt sichtbar


@router.post("/2fa/disable")
def totp_disable(body: CodeBody, request: Request, user: User = Depends(current_user), db: Session = Depends(get_db),
                 settings: Settings = Depends(get_settings)) -> dict:
    _password_account(request, user)
    ip = audit.client_ip(request)
    if throttle.blocked(ip, user.username):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Zu viele Fehlversuche. Bitte später erneut versuchen.")
    if not user.totp_enabled or not two_factor.check(user, body.code, settings):
        throttle.fail(ip, user.username)
        raise HTTPException(400, "Der Code ist falsch oder abgelaufen.")
    two_factor.reset(user)
    audit.record(db, request, "totp_disabled", user)
    db.commit()
    return {"ok": True}


# ---- OpenID Connect / OAuth2 ----

def _may_create(db: Session, settings: Settings, provider: str, external_id: str, info: dict, email: str) -> bool:
    """Mit AUTO_CREATE_DOMAINS entstehen neue Konten nur für diese E-Mail-Domains; vorhandene bleiben unberührt."""
    allowed = {d.strip().lstrip("@").lower() for d in settings.auto_create_domains.split(",") if d.strip()}
    if not allowed or db.scalar(select(User.id).where(User.provider == provider, User.external_id == external_id)):
        return True
    if info.get("email_verified") in (False, "false"):
        return False
    return "@" in email and email.rsplit("@", 1)[1].lower() in allowed


def _group_names(claim: object) -> list[str]:
    """Gruppen aus dem Token als Liste, damit nur ganze Namen zählen (kein Teilstring-Treffer)."""
    if isinstance(claim, str):
        return [claim]
    return [str(g) for g in claim] if isinstance(claim, (list, tuple)) else []


def _client(name: str, settings: Settings):
    register_oauth_clients(settings)
    enabled = settings.oidc_enabled if name == "oidc" else settings.oauth2_enabled
    if name not in ("oidc", "oauth2") or not enabled:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Anmeldeart nicht aktiviert.")
    return getattr(oauth, name)


@router.get("/{provider}/login")
async def external_login(provider: str, request: Request, settings: Settings = Depends(get_settings)):
    client = _client(provider, settings)
    return await client.authorize_redirect(request, f"{settings.base_url.rstrip('/')}/api/auth/{provider}/callback")


@router.get("/{provider}/callback")
async def external_callback(
    provider: str,
    request: Request,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    client = _client(provider, settings)
    try:
        token = await client.authorize_access_token(request)
        if provider == "oidc":
            info = token.get("userinfo") or await client.userinfo(token=token)
            groups = _group_names(info.get(settings.oidc_groups_claim))
            allowed = _may_create(db, settings, "oidc", str(info["sub"]), info, info.get("email") or "")
            user = None if not allowed else provision_external(
                db, settings, "oidc", str(info["sub"]),
                info.get("preferred_username") or info.get("email") or str(info["sub"]),
                info.get("email", ""), info.get("name", ""),
                (settings.oidc_admin_group in groups) if settings.oidc_admin_group else None,
            )
        else:
            resp = await client.get(settings.oauth2_userinfo_url, token=token)
            resp.raise_for_status()
            info = resp.json()
            allowed = _may_create(db, settings, "oauth2", str(info[settings.oauth2_id_field]), info,
                                  info.get(settings.oauth2_email_field) or "")
            user = None if not allowed else provision_external(
                db, settings, "oauth2", str(info[settings.oauth2_id_field]),
                str(info.get(settings.oauth2_username_field) or info[settings.oauth2_id_field]),
                info.get(settings.oauth2_email_field) or "", info.get(settings.oauth2_name_field) or "",
            )
    except (OAuthError, KeyError, ValueError) as exc:
        log.warning("%s-Anmeldung fehlgeschlagen: %s", provider, exc)
        audit.record(db, request, "login_failed", username=provider, detail={"error": str(exc)[:200]})
        db.commit()
        return RedirectResponse("/login?error=extern", status_code=302)

    if user is None or not user.is_active:
        audit.record(db, request, "login_denied", username=provider)
        db.commit()
        return RedirectResponse("/login?error=gesperrt", status_code=302)
    audit.record(db, request, "login", user, detail={"provider": provider})
    db.commit()
    redirect = RedirectResponse("/", status_code=302)
    set_session_cookie(redirect, user, settings, _new_device(db, request, user, settings))
    return redirect
