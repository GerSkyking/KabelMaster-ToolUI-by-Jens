"""Ausgabe-Variante und Paketverzeichnis."""
import os
import subprocess
import sys
import textwrap

from wtserver import packages


def test_edition_and_manifest_are_public(client) -> None:
    edition = client.get("/api/edition").json()
    assert edition["edition"] == "full" and "shop" in edition["features"]
    manifest = client.get("/api/packages/manifest").json()
    ids = [p["id"] for p in manifest["packages"]]
    assert {"cable", "search", "batch", "kmk", "translate"} <= set(ids)
    assert all(p["offline"] in ("full", "preview", "server") for p in manifest["packages"])


def test_light_manifest_drops_translate() -> None:
    ids = [p["id"] for p in packages.manifest("light", None)["packages"]]
    assert "translate" not in ids and "search" in ids


def test_light_edition_has_no_planning_routes() -> None:
    """EDITION=light muss beim Start Einkauf/Whiteboard/Kalender/Tagesbericht/Sicherungen weglassen."""
    code = textwrap.dedent("""
        import os, tempfile
        d = tempfile.mkdtemp()
        os.environ.update(EDITION="light", DATABASE_URL=f"sqlite:///{d}/t.db", DATA_DIR=d,
                          SECRET_KEY="x" * 40, LOG_TO_FILE="false", ADMIN_PASSWORD="admin-password-123")
        from wtserver.main import app
        paths = set(app.openapi()["paths"])
        assert "/api/edition" in paths and "/api/datasets/{dataset_id}/tools/{tool}/preview" in paths
        assert not any(p.startswith(("/api/shop", "/api/board", "/api/worklog", "/api/schedule", "/api/admin/backups", "/api/defects", "/api/cables")) for p in paths), paths
        print("light-ok")
    """)
    result = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True,
                            env={**os.environ, "PYTHONPATH": os.pathsep.join(sys.path)})
    assert "light-ok" in result.stdout, result.stderr[-800:]


