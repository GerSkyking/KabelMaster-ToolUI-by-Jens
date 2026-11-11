"""Tagesbericht als Text: pro Tag gezogene Kabel und Meter, aufgeschlüsselt nach Querschnitt, mit jedem Kabel."""
from __future__ import annotations

import re
from collections import defaultdict
from datetime import date, datetime
from typing import Any

import pandas as pd

from core.cable.cable_analysis import NO_CROSS_SECTION_LABEL, format_number, parse_number

Pulled = tuple[str, float]  # (Kabelbezeichnung, gezogene Länge)

DATE_FORMAT = "%d.%m.%y"
_DMY = re.compile(r"^\s*(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})\s*$")
_ISO = re.compile(r"^\s*(\d{4})-(\d{2})-(\d{2})")


def parse_date(value: object) -> date | None:
    """Liest TT.MM.JJ, TT.MM.JJJJ, JJJJ-MM-TT und Datumsobjekte; sonst None."""
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    text = str(value)
    try:
        if m := _DMY.match(text):
            day, month, year = int(m[1]), int(m[2]), int(m[3])
            return date(2000 + year if year < 100 else year, month, day)
        if m := _ISO.match(text):
            return date(int(m[1]), int(m[2]), int(m[3]))
    except ValueError:
        return None
    return None


def _label(raw: object) -> str:
    if raw is None or (isinstance(raw, float) and pd.isna(raw)) or not str(raw).strip():
        return NO_CROSS_SECTION_LABEL
    return str(raw).strip()


def collect_cables(
    dataframe: pd.DataFrame, mapping: dict[str, Any], start: date | None = None, end: date | None = None
) -> tuple[dict[date | None, dict[str, list[Pulled]]], int]:
    """{Tag: {Querschnitt: [(Kabel, Länge)]}} für gezogene Kabel; Schlüssel None = ohne Datum.
    Zweiter Wert: Anzahl außerhalb des Zeitraums."""
    pulled_col, date_col = mapping.get("pulled_length"), mapping.get("date")
    section_col, id_col = mapping.get("cross_section"), mapping.get("cable_id")
    days: dict[date | None, dict[str, list[Pulled]]] = defaultdict(lambda: defaultdict(list))
    skipped = 0
    for _, row in dataframe.iterrows():
        length = parse_number(row[pulled_col]) if pulled_col in dataframe.columns else None
        if not length or length <= 0:
            continue
        day = parse_date(row[date_col]) if date_col in dataframe.columns else None
        if (start or end) and (day is None or (start and day < start) or (end and day > end)):
            skipped += 1
            continue
        raw_id = row[id_col] if id_col in dataframe.columns else None
        cable = "" if raw_id is None or (isinstance(raw_id, float) and pd.isna(raw_id)) else str(raw_id).strip()
        label = _label(row[section_col] if section_col in dataframe.columns else None)
        days[day][label].append((cable or "(ohne Bezeichnung)", length))
    return days, skipped


def collect_days(
    dataframe: pd.DataFrame, mapping: dict[str, Any], start: date | None = None, end: date | None = None
) -> tuple[dict[date | None, dict[str, list[float]]], int]:
    """{Tag: {Querschnitt: [Längen]}} für gezogene Kabel; Schlüssel None = ohne Datum. Zweiter Wert: Anzahl ignoriert."""
    cables, skipped = collect_cables(dataframe, mapping, start, end)
    return {d: {s: [m for _, m in items] for s, items in sections.items()} for d, sections in cables.items()}, skipped


def day_totals(dataframe: pd.DataFrame, mapping: dict[str, Any]) -> dict[date, tuple[int, float]]:
    """Je Tag mit Datum: (Anzahl gezogener Kabel, Meter) - für die Kalenderansicht."""
    days, _ = collect_days(dataframe, mapping)
    return {d: (sum(len(v) for v in s.values()), sum(sum(v) for v in s.values())) for d, s in days.items() if d}


def _section_key(label: str) -> tuple[bool, float, str]:
    number = parse_number(label)
    return (number is None, number or 0, label)


def _natural(text: str) -> list:
    return [(0, int(p), "") if p.isdigit() else (1, 0, p.lower()) for p in re.split(r"(\d+)", text) if p]


def _line(count: int, meters: float) -> str:
    return f"{count} Kabel, {format_number(meters)} m"


def daily_report_text(
    dataframe: pd.DataFrame,
    mapping: dict[str, Any],
    title: str = "",
    start: date | None = None,
    end: date | None = None,
    generated: datetime | None = None,
) -> str:
    days, _ = collect_cables(dataframe, mapping, start, end)
    now = generated or datetime.now()
    lines = ["UW Kabel-Master ToolUI by Jens - Tagesbericht Kabelzug"]
    if title:
        lines.append(title)
    if start or end:
        lines.append(f"Zeitraum: {start.strftime(DATE_FORMAT) if start else 'Anfang'} - {end.strftime(DATE_FORMAT) if end else 'heute'}")
    lines += [f"Erstellt: {now.strftime('%d.%m.%y %H:%M')}", ""]

    total_count, total_m = 0, 0.0
    per_section_total: dict[str, list[float]] = defaultdict(list)
    ordered = sorted((d for d in days if d is not None)) + ([None] if None in days else [])
    for day in ordered:
        sections = days[day]
        count = sum(len(v) for v in sections.values())
        meters = sum(m for v in sections.values() for _, m in v)
        lines.append(f"== {day.strftime(DATE_FORMAT) if day else 'ohne Datum'} ==")
        lines.append(f"Gesamt: {_line(count, meters)}")
        for label in sorted(sections, key=_section_key):
            items = sections[label]
            lengths = [m for _, m in items]
            lines.append(f"  {label}: {_line(len(lengths), sum(lengths))}")
            width = max(len(c) for c, _ in items)
            for cable, length in sorted(items, key=lambda i: _natural(i[0])):
                lines.append(f"      {cable.ljust(width)}  {format_number(length):>8} m")
            per_section_total[label].extend(lengths)
        lines.append("")
        total_count += count
        total_m += meters
    if not ordered:
        lines += ["Keine gezogenen Kabel im Zeitraum.", ""]
    else:
        lines.append("== Summe ==")
        lines.append(f"Gesamt: {_line(total_count, total_m)}")
        for label in sorted(per_section_total, key=_section_key):
            lines.append(f"  {label}: {_line(len(per_section_total[label]), sum(per_section_total[label]))}")
    return "\n".join(lines).rstrip() + "\n"
