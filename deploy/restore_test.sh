#!/bin/sh
# Wiederherstellungstest: neueste Sicherung in eine leere Wegwerf-Datenbank zurückspielen, danach alles entfernen.
# Wöchentlich z. B. per cron:  0 4 * * 0  /pfad/zum/projekt/deploy/restore_test.sh
cd "$(dirname "$0")/.." || exit 1
docker compose --profile restoretest run --rm restoretest
status=$?
docker compose --profile restoretest rm -sfv restoretest-db
exit $status
