# Wiederherstellungstest: neueste Sicherung in eine leere Wegwerf-Datenbank zurückspielen, danach alles entfernen.
# Wöchentlich z. B. über die Windows-Aufgabenplanung starten.
Set-Location (Join-Path $PSScriptRoot "..")
docker compose --profile restoretest run --rm restoretest
$status = $LASTEXITCODE
docker compose --profile restoretest rm -sfv restoretest-db
exit $status
