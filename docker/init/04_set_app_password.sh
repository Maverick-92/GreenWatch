#!/bin/sh
set -e
APP_PW="${APP_DB_PASSWORD:-greenwatch_app_dev}"
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v app_pw="$APP_PW" <<'EOSQL'
SELECT format('ALTER ROLE greenwatch_app WITH PASSWORD %L', :'app_pw') \gexec
EOSQL