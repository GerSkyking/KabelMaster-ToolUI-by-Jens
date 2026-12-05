"""Datenmodell. Zeilen eines Datensatzes (Excel-Liste) sind JSON-Dokumente mit Revision und Änderungs-Zähler,
damit Offline-Clients inkrementell synchronisieren können."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from sqlalchemy import JSON, Boolean, DateTime, Float, ForeignKey, Integer, String, Text, UniqueConstraint, false, text, true
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from wtserver.db import Base

JsonType = JSON().with_variant(JSONB(), "postgresql")


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"
    __table_args__ = (UniqueConstraint("provider", "external_id", name="uq_user_identity"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String(150), unique=True, index=True)
    email: Mapped[str] = mapped_column(String(255), default="")
    display_name: Mapped[str] = mapped_column(String(255), default="")
    password_hash: Mapped[str | None] = mapped_column(String(255), nullable=True)
    provider: Mapped[str] = mapped_column(String(20), default="local")  # local | ldap | oidc | oauth2
    external_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    role: Mapped[str] = mapped_column(String(20), default="user")  # admin | user
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Zwei-Faktor-Anmeldung (TOTP): Geheimnis verschlüsselt, Wiederherstellungscodes nur als Hash
    totp_secret: Mapped[str] = mapped_column(String(255), default="", server_default="")
    totp_enabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    totp_recovery: Mapped[list | None] = mapped_column(JsonType, nullable=True)
    totp_last: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))  # kein Code zweimal
    # Sitzungen ohne Kennung (vor Einführung der Geräteliste) gelten nur, wenn sie danach ausgestellt wurden
    sessions_valid_from: Mapped[float] = mapped_column(Float, default=0, server_default=text("0"))


class Project(Base):
    __tablename__ = "projects"

    id: Mapped[int] = mapped_column(primary_key=True)
    slug: Mapped[str] = mapped_column(String(80), unique=True, index=True)  # Name des Arbeitsverzeichnisses
    name: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="")
    site_address: Mapped[str] = mapped_column(String(300), default="", server_default="")  # für die Navigation
    hotel_name: Mapped[str] = mapped_column(String(200), default="", server_default="")
    hotel_address: Mapped[str] = mapped_column(String(300), default="", server_default="")
    archived: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())  # abgeschlossen
    seq: Mapped[int] = mapped_column(Integer, default=0)  # Änderungs-Zähler für die Synchronisation
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    members: Mapped[list["ProjectMember"]] = relationship(cascade="all, delete-orphan", back_populates="project")
    datasets: Mapped[list["Dataset"]] = relationship(cascade="all, delete-orphan", back_populates="project")
    notes: Mapped[list["Note"]] = relationship(cascade="all, delete-orphan", order_by="Note.updated_at.desc()")


class ProjectMember(Base):
    __tablename__ = "project_members"
    __table_args__ = (UniqueConstraint("project_id", "user_id", name="uq_member"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    role: Mapped[str] = mapped_column(String(20), default="viewer")  # owner | bauleiter | editor | viewer

    project: Mapped[Project] = relationship(back_populates="members")
    user: Mapped[User] = relationship()


class Note(Base):
    """Notiz im Markdown-Format; gehört zu einem Projekt. ``version`` verhindert stilles Überschreiben."""
    __tablename__ = "notes"

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    title: Mapped[str] = mapped_column(String(200), default="")
    body: Mapped[str] = mapped_column(Text, default="")
    version: Mapped[int] = mapped_column(Integer, default=1)
    created_by: Mapped[str] = mapped_column(String(150), default="")
    updated_by: Mapped[str] = mapped_column(String(150), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class Dataset(Base):
    __tablename__ = "datasets"

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    source_file: Mapped[str] = mapped_column(String(255), default="")
    columns: Mapped[list[str]] = mapped_column(JsonType, default=list)
    # Reiter-spezifische Einstellungen: Spaltenzuordnung (Kabelzug), Auto-Datum, kurze Enden ...
    settings: Mapped[dict[str, Any]] = mapped_column(JsonType, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)

    project: Mapped[Project] = relationship(back_populates="datasets")
    rows: Mapped[list["Row"]] = relationship(cascade="all, delete-orphan", back_populates="dataset")


class Row(Base):
    __tablename__ = "rows"

    id: Mapped[int] = mapped_column(primary_key=True)
    dataset_id: Mapped[int] = mapped_column(ForeignKey("datasets.id", ondelete="CASCADE"), index=True)
    idx: Mapped[int] = mapped_column(Integer, default=0)  # Reihenfolge wie in der Excel-Datei
    data: Mapped[dict[str, Any]] = mapped_column(JsonType, default=dict)
    rev: Mapped[int] = mapped_column(Integer, default=1)
    seq: Mapped[int] = mapped_column(Integer, default=0, index=True)  # Projekt-seq bei letzter Änderung
    deleted: Mapped[bool] = mapped_column(Boolean, default=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_by: Mapped[str] = mapped_column(String(150), default="")

    dataset: Mapped[Dataset] = relationship(back_populates="rows")


class RowChange(Base):
    """Änderungsprotokoll je Feld (für Versionsvergleiche und Nachvollziehbarkeit)."""
    __tablename__ = "row_changes"

    id: Mapped[int] = mapped_column(primary_key=True)
    dataset_id: Mapped[int] = mapped_column(ForeignKey("datasets.id", ondelete="CASCADE"), index=True)
    row_id: Mapped[int] = mapped_column(Integer, index=True)
    field: Mapped[str] = mapped_column(String(255))
    old: Mapped[Any] = mapped_column(JsonType, nullable=True)
    new: Mapped[Any] = mapped_column(JsonType, nullable=True)
    kind: Mapped[str] = mapped_column(String(20), default="edit")  # edit | resolve | label | create | delete | translate | undo
    batch: Mapped[str | None] = mapped_column(String(32), nullable=True, index=True)  # gemeinsamer Lauf (Übersetzer, Rückgängig)
    by: Mapped[str] = mapped_column(String(150), default="")
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)


class Conflict(Base):
    """Zwei Personen haben dasselbe Feld unterschiedlich geändert - jemand muss entscheiden."""
    __tablename__ = "conflicts"

    id: Mapped[int] = mapped_column(primary_key=True)
    dataset_id: Mapped[int] = mapped_column(ForeignKey("datasets.id", ondelete="CASCADE"), index=True)
    row_id: Mapped[int] = mapped_column(Integer, index=True)
    field: Mapped[str] = mapped_column(String(255))
    base_value: Mapped[Any] = mapped_column(JsonType, nullable=True)
    server_value: Mapped[Any] = mapped_column(JsonType, nullable=True)
    server_by: Mapped[str] = mapped_column(String(150), default="")
    server_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    proposed_value: Mapped[Any] = mapped_column(JsonType, nullable=True)
    proposed_by: Mapped[str] = mapped_column(String(150), default="")
    proposed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    status: Mapped[str] = mapped_column(String(10), default="pending", index=True)  # pending | resolved
    resolution: Mapped[str] = mapped_column(String(10), default="")  # server | proposed
    resolved_by: Mapped[str] = mapped_column(String(150), default="")
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class Template(Base):
    """Vorlage, global gespeichert unter Vorlagen/<Benutzer>/<Name>. shared: alle sehen sie, sonst nur der Besitzer. Ändern darf nur der Besitzer (oder Admin)."""
    __tablename__ = "templates"
    __table_args__ = (UniqueConstraint("owner_id", "tab_id", "name", name="uq_template"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    owner_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    owner_name: Mapped[str] = mapped_column(String(150), default="")
    tab_id: Mapped[str] = mapped_column(String(30), index=True)
    name: Mapped[str] = mapped_column(String(200))
    data: Mapped[dict[str, Any]] = mapped_column(JsonType, default=dict)
    shared: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())  # False = nur der Besitzer
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class ExportRun(Base):
    """Ein KMK-Export (PDF/Excel). Die enthaltenen Kabel können danach als beschriftet abgehakt werden."""
    __tablename__ = "export_runs"

    id: Mapped[int] = mapped_column(primary_key=True)
    dataset_id: Mapped[int] = mapped_column(ForeignKey("datasets.id", ondelete="CASCADE"), index=True)
    tool: Mapped[str] = mapped_column(String(20), default="kmk")
    created_by: Mapped[str] = mapped_column(String(150), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    formats: Mapped[list[str]] = mapped_column(JsonType, default=list)
    row_ids: Mapped[list[int]] = mapped_column(JsonType, default=list)
    # je Ziel: "" offen, sonst Datum TT.MM.JJ der Markierung
    status: Mapped[dict[str, Any]] = mapped_column(JsonType, default=dict)
    note: Mapped[str] = mapped_column(String(255), default="")


def purge_datasets(db, dataset_ids: list[int]) -> None:
    """Löscht alles, was an Datensätzen hängt, mit je einem DELETE (statt jede Zeile einzeln zu laden)."""
    from sqlalchemy import delete

    if not dataset_ids:
        return
    for model in (Row, RowChange, Conflict, ExportRun, ShareLink):
        db.execute(delete(model).where(model.dataset_id.in_(dataset_ids)))


class Backup(Base):
    __tablename__ = "backups"

    id: Mapped[int] = mapped_column(primary_key=True)
    filename: Mapped[str] = mapped_column(String(255), unique=True)
    kind: Mapped[str] = mapped_column(String(20), default="manual")  # manual | auto | pre-restore | upload
    created_by: Mapped[str] = mapped_column(String(150), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)
    size: Mapped[int] = mapped_column(Integer, default=0)
    summary: Mapped[dict[str, Any]] = mapped_column(JsonType, default=dict)


class ApiKey(Base):
    __tablename__ = "api_keys"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(100))
    prefix: Mapped[str] = mapped_column(String(16))
    key_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    revoked: Mapped[bool] = mapped_column(Boolean, default=False)

    user: Mapped[User] = relationship()


class ShareLink(Base):
    __tablename__ = "share_links"

    id: Mapped[int] = mapped_column(primary_key=True)
    dataset_id: Mapped[int] = mapped_column(ForeignKey("datasets.id", ondelete="CASCADE"), index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    label: Mapped[str] = mapped_column(String(200), default="")
    mode: Mapped[str] = mapped_column(String(10), default="view")  # view | edit
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked: Mapped[bool] = mapped_column(Boolean, default=False)

    dataset: Mapped[Dataset] = relationship()


class AuditLog(Base):
    __tablename__ = "audit_log"

    id: Mapped[int] = mapped_column(primary_key=True)
    ts: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)
    user_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    username: Mapped[str] = mapped_column(String(150), default="")
    action: Mapped[str] = mapped_column(String(80), index=True)
    target: Mapped[str] = mapped_column(String(255), default="")
    ip: Mapped[str] = mapped_column(String(64), default="")
    detail: Mapped[dict[str, Any]] = mapped_column(JsonType, default=dict)


class CatalogItem(Base):
    """Artikel der allgemeinen Liste (für alle Projekte). Gehört zu keinem Warenkorb, bis jemand ihn anfordert."""
    __tablename__ = "catalog_items"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(200), index=True)
    article_no: Mapped[str] = mapped_column(String(100), default="")
    category: Mapped[str] = mapped_column(String(100), default="")
    unit: Mapped[str] = mapped_column(String(30), default="Stk")
    note: Mapped[str] = mapped_column(String(500), default="")
    image: Mapped[str] = mapped_column(String(120), default="")  # Dateiname unter DATA_DIR/catalog
    created_by: Mapped[str] = mapped_column(String(150), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class ShopRequest(Base):
    """Bedarf: etwas mitbringen oder prüfen. Status ergibt sich aus packed_at / done_at.
    Name und Artikelnummer sind kopiert, damit das Archiv auch nach dem Löschen eines Katalogartikels stimmt."""
    __tablename__ = "shop_requests"

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)  # None = ohne Projekt
    catalog_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    title: Mapped[str] = mapped_column(String(200))
    article_no: Mapped[str] = mapped_column(String(100), default="")
    unit: Mapped[str] = mapped_column(String(30), default="Stk")
    qty: Mapped[float] = mapped_column(Float, default=1)
    kind: Mapped[str] = mapped_column(String(10), default="bringen")  # bringen | pruefen
    due: Mapped[str] = mapped_column(String(10), default="")  # JJJJ-MM-TT, optional
    note: Mapped[str] = mapped_column(String(500), default="")
    requested_by: Mapped[str] = mapped_column(String(150), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)
    packed_by: Mapped[str] = mapped_column(String(150), default="")
    packed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    done_by: Mapped[str] = mapped_column(String(150), default="")
    done_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)


class BoardNote(Base):
    """Haftnotiz auf dem Whiteboard. project_id None = gemeinsames Whiteboard für alle Projekte."""
    __tablename__ = "board_notes"

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    text: Mapped[str] = mapped_column(Text, default="")
    color: Mapped[str] = mapped_column(String(10), default="yellow")
    x: Mapped[float] = mapped_column(Float, default=20)
    y: Mapped[float] = mapped_column(Float, default=20)
    w: Mapped[float] = mapped_column(Float, default=200)
    h: Mapped[float] = mapped_column(Float, default=140)
    created_by: Mapped[str] = mapped_column(String(150), default="")
    updated_by: Mapped[str] = mapped_column(String(150), default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class WorkLog(Base):
    """Tagesbericht: was ich an einem Tag im Projekt gemacht habe. Ihn sehen der Autor und die Bauleitung des Projekts."""
    __tablename__ = "work_logs"

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(Integer, index=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    day: Mapped[str] = mapped_column(String(10), index=True)  # JJJJ-MM-TT
    entered_by: Mapped[int | None] = mapped_column(Integer, nullable=True)  # von der Bauleitung für user_id angelegt
    text: Mapped[str] = mapped_column(Text, default="")
    hours: Mapped[float | None] = mapped_column(Float, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class DiaryConfig(Base):
    """Bautagebuch-Stammdaten eines Projekts: Auftrag, Baustelle, Standard-Stunden und Personenliste."""
    __tablename__ = "diary_configs"

    project_id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    order_no: Mapped[str] = mapped_column(String(100), default="")
    site1: Mapped[str] = mapped_column(String(200), default="")
    site2: Mapped[str] = mapped_column(String(200), default="")
    default_hours: Mapped[float] = mapped_column(Float, default=8.0)
    persons: Mapped[list] = mapped_column(JsonType, default=list)  # [{first, last, function}]
    weather_place: Mapped[str] = mapped_column(String(120), default="", server_default="")  # Ort/PLZ für den Wettervorschlag
    reminder: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())  # an fehlende Berichte erinnern
    skipped_days: Mapped[list | None] = mapped_column(JsonType, nullable=True)  # Tage ohne Baustellenbetrieb


class DiaryReport(Base):
    """Ein Bautagebuch-Blatt. ``version`` verhindert stilles Überschreiben, ``closed`` sperrt den Bericht."""
    __tablename__ = "diary_reports"
    __table_args__ = (UniqueConstraint("project_id", "number", name="uq_diary_number"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(Integer, index=True)
    number: Mapped[int] = mapped_column(Integer)
    day: Mapped[str] = mapped_column(String(10), index=True)  # JJJJ-MM-TT
    data: Mapped[dict] = mapped_column(JsonType, default=dict)
    signatures: Mapped[dict | None] = mapped_column(JsonType, nullable=True)  # {rolle: {name, image, at}}
    closed: Mapped[bool] = mapped_column(Boolean, default=False)
    closed_by: Mapped[str] = mapped_column(String(255), default="")
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    version: Mapped[int] = mapped_column(Integer, default=1)
    created_by: Mapped[str] = mapped_column(String(255), default="")
    updated_by: Mapped[str] = mapped_column(String(255), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class DiaryPhoto(Base):
    __tablename__ = "diary_photos"

    id: Mapped[int] = mapped_column(primary_key=True)
    report_id: Mapped[int] = mapped_column(Integer, index=True)
    filename: Mapped[str] = mapped_column(String(80))
    caption: Mapped[str] = mapped_column(String(200), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class ScheduleEvent(Base):
    """Eintrag im Zeitplan/Kalender eines Projekts (project_id None = für alle sichtbar). Datumsangaben JJJJ-MM-TT."""
    __tablename__ = "schedule_events"

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    title: Mapped[str] = mapped_column(String(200))
    start: Mapped[str] = mapped_column(String(10), index=True)
    end: Mapped[str] = mapped_column(String(10), default="")  # leer = eintägig; einschließlich
    kind: Mapped[str] = mapped_column(String(12), default="phase")  # phase | termin | urlaub | meilenstein
    color: Mapped[str] = mapped_column(String(10), default="blue")
    note: Mapped[str] = mapped_column(String(500), default="")
    done: Mapped[bool] = mapped_column(Boolean, default=False)
    created_by: Mapped[str] = mapped_column(String(150), default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class CalendarFeed(Base):
    """Externer Kalender (iCal/ICS-Link, z. B. Urlaub oder Termine). Der Server holt ihn ab und merkt sich die Termine."""
    __tablename__ = "calendar_feeds"

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(200))
    url: Mapped[str] = mapped_column(String(1000))
    color: Mapped[str] = mapped_column(String(10), default="gray")
    events: Mapped[list[Any]] = mapped_column(JsonType, default=list)
    fetched_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    error: Mapped[str] = mapped_column(String(300), default="")
    created_by: Mapped[str] = mapped_column(String(150), default="")


class AppSetting(Base):
    """In der Oberfläche änderbare Server-Einstellungen (z. B. zweites Sicherungsziel)."""
    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(String(60), primary_key=True)
    value: Mapped[Any] = mapped_column(JsonType, default=dict)


class Defect(Base):
    """Mangel auf der Baustelle mit Status und Termin."""
    __tablename__ = "defects"

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(Integer, index=True)
    title: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="")
    place: Mapped[str] = mapped_column(String(200), default="")
    assignee: Mapped[str] = mapped_column(String(150), default="")  # Benutzername, optional
    status: Mapped[str] = mapped_column(String(12), default="offen", index=True)  # offen | arbeit | erledigt
    due: Mapped[str] = mapped_column(String(10), default="")
    created_by: Mapped[str] = mapped_column(String(150), default="")
    updated_by: Mapped[str] = mapped_column(String(150), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)
    # bleibende Kennung für die Fotos (die id ändert sich beim Wiederherstellen)
    uid: Mapped[str] = mapped_column(String(32), default="", server_default="")


class Snippet(Base):
    """Textbaustein für wiederkehrende Tätigkeiten; ``shared`` = für alle sichtbar."""
    __tablename__ = "snippets"

    id: Mapped[int] = mapped_column(primary_key=True)
    owner_id: Mapped[int] = mapped_column(Integer, index=True)
    owner_name: Mapped[str] = mapped_column(String(150), default="")
    text: Mapped[str] = mapped_column(String(500))
    shared: Mapped[bool] = mapped_column(Boolean, default=False)


class Attachment(Base):
    """Foto an einem Kabel, Schrank oder Mangel. Zugeordnet über die Bezeichnung bzw. Kennung, damit es neue
    Importe und das Wiederherstellen überlebt."""
    __tablename__ = "attachments"

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(Integer, index=True)
    kind: Mapped[str] = mapped_column(String(10))  # kabel | schrank | trommel | schein (Bestellschein) | vorher | nachher (Mangel)
    ref: Mapped[str] = mapped_column(String(200), index=True)
    filename: Mapped[str] = mapped_column(String(80))
    caption: Mapped[str] = mapped_column(String(200), default="")
    created_by: Mapped[str] = mapped_column(String(150), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Drum(Base):
    """Trommel, Ring oder Restende: Anfangslänge, Standort; der Rest ergibt sich aus den Abzügen."""
    __tablename__ = "drums"

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(Integer, index=True)
    label: Mapped[str] = mapped_column(String(100))
    cable_type: Mapped[str] = mapped_column(String(150), default="")
    length: Mapped[float] = mapped_column(Float, default=0)
    location: Mapped[str] = mapped_column(String(10), default="baustelle")  # baustelle | lager | rest | bestellt | leer
    note: Mapped[str] = mapped_column(String(500), default="")
    created_by: Mapped[str] = mapped_column(String(150), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    kind: Mapped[str] = mapped_column(String(10), default="trommel", server_default="trommel")  # trommel | ring | rest
    # aufgedruckte Meterzahl am Anfang; 0 = Kabel ohne Meterzahlen ("0000")
    start_mark: Mapped[float] = mapped_column(Float, default=0, server_default=text("0"))


class DrumPull(Base):
    """Von einer Trommel abgezogene Länge, wahlweise mit Kabelnummer."""
    __tablename__ = "drum_pulls"

    id: Mapped[int] = mapped_column(primary_key=True)
    drum_id: Mapped[int] = mapped_column(Integer, index=True)
    cable_no: Mapped[str] = mapped_column(String(200), default="")
    length: Mapped[float] = mapped_column(Float, default=0)
    by: Mapped[str] = mapped_column(String(150), default="")
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    start_mark: Mapped[float] = mapped_column(Float, default=0, server_default=text("0"))  # Von aus dem Kabelzug
    end_mark: Mapped[float] = mapped_column(Float, default=0, server_default=text("0"))  # Bis = aktuelle Zahl
    # aus dem Kabelzug gebucht: je Kabel nur ein Abzug, spätere Korrekturen ersetzen ihn
    from_cable: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())


DEFAULT_TEST = "ISO-Prüfung"


class CableTest(Base):
    """Prüfliste: ein Kabel (nach Nummer), das geprüft werden soll bzw. wurde."""
    __tablename__ = "cable_tests"

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(Integer, index=True)
    cable_no: Mapped[str] = mapped_column(String(200), index=True)
    # Art der Prüfung; dasselbe Kabel kann für verschiedene Prüfungen eingetragen sein
    kind: Mapped[str] = mapped_column(String(60), default=DEFAULT_TEST, server_default=DEFAULT_TEST)
    result: Mapped[str] = mapped_column(String(10), default="offen")  # offen | ok | fehler
    note: Mapped[str] = mapped_column(String(500), default="")
    tested_by: Mapped[str] = mapped_column(String(150), default="")
    tested_on: Mapped[str] = mapped_column(String(10), default="")
    created_by: Mapped[str] = mapped_column(String(150), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class PushSubscription(Base):
    """Ein Gerät, das Benachrichtigungen erhalten möchte (Web Push)."""
    __tablename__ = "push_subscriptions"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    endpoint: Mapped[str] = mapped_column(String(1000), unique=True)
    p256dh: Mapped[str] = mapped_column(String(200))
    auth: Mapped[str] = mapped_column(String(100))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class UserSession(Base):
    """Ein angemeldetes Gerät; ohne (oder mit widerrufenem) Eintrag gilt dessen Sitzung nicht mehr."""
    __tablename__ = "user_sessions"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    user_agent: Mapped[str] = mapped_column(String(300), default="")
    ip: Mapped[str] = mapped_column(String(64), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    last_seen: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Favorite(Base):
    """Angeheftetes Projekt oder angeheftete Liste je Benutzer."""
    __tablename__ = "favorites"
    __table_args__ = (UniqueConstraint("user_id", "kind", "ref_id", name="uq_favorite"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    kind: Mapped[str] = mapped_column(String(10))  # project | dataset
    ref_id: Mapped[int] = mapped_column(Integer)


class ProtocolTemplate(Base):
    """Hochgeladene Excel-Vorlage für Protokolle (die Datei liegt in DATA_DIR/protokolle)."""
    __tablename__ = "protocol_templates"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(200))
    filename: Mapped[str] = mapped_column(String(80))
    uploaded_by: Mapped[str] = mapped_column(String(150), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class ProtocolRecord(Base):
    """Ein ausgefülltes Protokoll eines Projekts (Werte je Zelle des gewählten Blatts)."""
    __tablename__ = "protocol_records"

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(Integer, index=True)
    template_id: Mapped[int] = mapped_column(Integer, index=True)
    sheet: Mapped[str] = mapped_column(String(100))
    title: Mapped[str] = mapped_column(String(200))
    values: Mapped[Any] = mapped_column(JsonType, default=dict)
    updated_by: Mapped[str] = mapped_column(String(150), default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)
