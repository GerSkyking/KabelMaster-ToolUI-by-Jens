"""Farbdefinitionen und farbgebundene Suchbegriffe für Reiter 3 (Farbmarkierung)."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any


# Arten einer Zusatzspalte der Farbmarkierung:
#   "color" (alte Vorlagen, Standard): trägt den Namen der zugeordneten Farbe ein
#   "empty": leere Spalte zum Ausfüllen
#   "len" / "from" / "to": Autosumme - "len" erhält in Excel =ABS(Von-Bis) aus "from" und "to" derselben Gruppe
COLUMN_KINDS = ("color", "empty", "len", "from", "to")


@dataclass
class ColorColumn:
    """Eine benannte Zusatz-Ausgabespalte (Farbname, leer oder Teil einer Autosumme)."""

    id: int
    name: str
    width_px: int = 100
    kind: str = "color"
    group: int | None = None  # verbindet "len", "from" und "to" einer Autosumme
    output_enabled: bool = True
    output_order: int | None = None  # None: hinter den Datenspalten

    def to_dict(self) -> dict[str, Any]:
        data: dict[str, Any] = {"id": self.id, "name": self.name, "width_px": self.width_px}
        if self.kind != "color":
            data["kind"] = self.kind
        if self.group is not None:
            data["group"] = self.group
        if not self.output_enabled:
            data["output_enabled"] = False
        if self.output_order is not None:
            data["output_order"] = self.output_order
        return data

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "ColorColumn":
        kind = str(data.get("kind") or "color")
        group = data.get("group")
        return cls(
            id=int(data["id"]),
            name=str(data["name"]),
            width_px=int(data.get("width_px", 100)),
            kind=kind if kind in COLUMN_KINDS else "color",
            group=int(group) if group is not None else None,
            output_enabled=data.get("output_enabled", True) is not False,
            output_order=int(data["output_order"]) if data.get("output_order") is not None else None,
        )


@dataclass
class ColorDefinition:
    """Eine benannte Farbe mit Transparenzgrad für die Zellenmarkierung."""

    id: int
    name: str
    color_hex: str  # z. B. "#FFFF00"
    alpha: int = 30  # 0 = vollständig deckend, 100 = vollständig transparent
    column_id: int | None = None  # Zugeordnete ColorColumn-ID (optional)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "color_hex": self.color_hex,
            "alpha": self.alpha,
            "column_id": self.column_id,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "ColorDefinition":
        return cls(
            id=int(data["id"]),
            name=str(data["name"]),
            color_hex=str(data["color_hex"]),
            alpha=int(data.get("alpha", 30)),
            column_id=data.get("column_id"),
        )


@dataclass
class ColorSearchTerm:
    """Suchbegriff mit Referenz auf eine Farb-ID – keine direkte Farbspeicherung."""

    term: str
    enabled: bool = True
    color_id: int = 1

    def to_dict(self) -> dict[str, Any]:
        return {"term": self.term, "enabled": self.enabled, "color_id": self.color_id}

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "ColorSearchTerm":
        return cls(
            term=str(data.get("term", "")),
            enabled=bool(data.get("enabled", True)),
            color_id=int(data.get("color_id", 1)),
        )
