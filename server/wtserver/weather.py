"""Wettervorschlag fürs Bautagebuch: Ort über OpenStreetMap (Nominatim) finden, Messwerte vom Deutschen Wetterdienst
(Bright Sky). Nach außen gehen nur der eingetragene Ort, die Koordinaten und das Datum - und nur auf Knopfdruck."""
from __future__ import annotations

from functools import lru_cache

import httpx

GEOCODE = "https://nominatim.openstreetmap.org/search"
WEATHER = "https://api.brightsky.dev/weather"
HEADERS = {"User-Agent": "UW-Kabel-Master (Bautagebuch)"}
TIMEOUT = httpx.Timeout(12, connect=6)


class WeatherError(RuntimeError):
    pass


def _get(url: str, params: dict) -> object:
    try:
        response = httpx.get(url, params=params, headers=HEADERS, timeout=TIMEOUT, follow_redirects=True)
        response.raise_for_status()
        return response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise WeatherError("Der Wetterdienst ist gerade nicht erreichbar.") from exc


@lru_cache(maxsize=256)
def locate(place: str) -> tuple[float, float]:
    found = _get(GEOCODE, {"q": place, "format": "json", "limit": 1})
    if not found:
        raise WeatherError(f"Ort „{place}“ nicht gefunden (z. B. Postleitzahl und Ort angeben).")
    return round(float(found[0]["lat"]), 3), round(float(found[0]["lon"]), 3)


def summarize(hours: list[dict], first: int = 7, last: int = 17) -> dict:
    """Aus Stundenwerten die Angaben des Tagesblatts: Temperaturspanne und angekreuztes Wetter während der Arbeitszeit."""
    day = [h for h in hours if first <= int(str(h.get("timestamp", ""))[11:13] or -1) <= last]
    temps = [h["temperature"] for h in day if h.get("temperature") is not None]
    if not temps:
        raise WeatherError("Für diesen Tag gibt es noch keine Wetterdaten.")
    clouds = [h["cloud_cover"] for h in day if h.get("cloud_cover") is not None]
    cover = sum(clouds) / len(clouds) if clouds else None
    rain = sum(h.get("precipitation") or 0 for h in day)
    keys = []
    if cover is not None and cover < 60:
        keys.append("sonne")
    if cover is not None and cover >= 60:
        keys.append("bedeckt")
    snow = any(h.get("condition") in ("snow", "sleet") for h in day)
    if rain >= 0.5 and not snow:
        keys.append("regen")
    if snow:
        keys.append("schnee")
    if min(temps) <= 0:
        keys.append("frost")
    return {"weather": keys, "temp_from": round(min(temps)), "temp_to": round(max(temps))}


def suggest(place: str, day: str, timezone: str) -> dict:
    lat, lon = locate(place.strip())
    data = _get(WEATHER, {"lat": lat, "lon": lon, "date": day, "tz": timezone})
    return summarize(data.get("weather", []) if isinstance(data, dict) else [])
