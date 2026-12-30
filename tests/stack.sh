#!/usr/bin/env bash
# Two made-up schools on this computer, each with its own real database, sign-in service and API.
# Usage: tests/stack.sh up | down      Needs Docker. Throwaway passwords; nothing here is a real secret.
set -euo pipefail
cd "$(dirname "$0")/.."
down(){ docker rm -fv school-{a,b}-{db,auth,rest,files} >/dev/null 2>&1 || true; docker network rm school-test >/dev/null 2>&1 || true; }
school(){ # name, auth port, rest port, files port
  local n=$1 secret="test-only-secret-for-school-$1-0123456789abcdef" pg=school-$1-db
  docker run -d --name "$pg" --network school-test -e POSTGRES_PASSWORD=postgres -e JWT_SECRET="$secret" supabase/postgres:17.6.1.063 >/dev/null
  for _ in $(seq 60); do docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 1; done
  docker exec -e PGPASSWORD=postgres "$pg" psql -qh 127.0.0.1 -U supabase_admin -d postgres -c "alter role supabase_auth_admin password 'postgres'; alter role authenticator password 'postgres'; alter role supabase_storage_admin password 'postgres';"
  docker run -d --name "school-$n-auth" --network school-test -p "127.0.0.1:$2:9999" \
    -e GOTRUE_API_HOST=0.0.0.0 -e GOTRUE_API_PORT=9999 -e API_EXTERNAL_URL="http://127.0.0.1:$2" \
    -e GOTRUE_DB_DRIVER=postgres -e GOTRUE_DB_DATABASE_URL="postgres://supabase_auth_admin:postgres@$pg:5432/postgres" \
    -e GOTRUE_SITE_URL=http://127.0.0.1:8080 -e GOTRUE_JWT_SECRET="$secret" -e GOTRUE_JWT_AUD=authenticated \
    -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated -e GOTRUE_JWT_EXP=3600 -e GOTRUE_EXTERNAL_EMAIL_ENABLED=true \
    -e GOTRUE_MAILER_AUTOCONFIRM=true -e GOTRUE_PASSWORD_MIN_LENGTH=8 supabase/gotrue:v2.200.0 >/dev/null
  for _ in $(seq 60); do curl -sf "http://127.0.0.1:$2/health" >/dev/null && break; sleep 1; done
  docker run -d --name "school-$n-files" --network school-test -p "127.0.0.1:$4:5000" \
    -e DATABASE_URL="postgres://supabase_storage_admin:postgres@$pg:5432/postgres" -e AUTH_JWT_SECRET="$secret" -e PGRST_JWT_SECRET="$secret" \
    -e ANON_KEY=unused -e SERVICE_KEY=unused -e TENANT_ID=test -e REGION=local -e GLOBAL_S3_BUCKET=files -e FILE_SIZE_LIMIT=52428800 \
    -e STORAGE_BACKEND=file -e FILE_STORAGE_BACKEND_PATH=/tmp/files supabase/storage-api:v1.28.0 >/dev/null
  for _ in $(seq 60); do curl -sf "http://127.0.0.1:$4/status" >/dev/null && break; sleep 1; done
  # hosted Supabase grants these itself; the access rules decide what each person can reach
  docker exec -e PGPASSWORD=postgres "$pg" psql -qU supabase_admin -d postgres -c "grant all on storage.buckets, storage.objects to postgres, anon, authenticated, service_role; grant usage on schema storage to postgres, anon, authenticated;"
  for f in supabase/migrations/*.sql; do docker exec -i "$pg" psql -q -v ON_ERROR_STOP=1 --single-transaction -U postgres -d postgres < "$f"; done
  docker run -d --name "school-$n-rest" --network school-test -p "127.0.0.1:$3:3000" \
    -e PGRST_DB_URI="postgres://authenticator:postgres@$pg:5432/postgres" -e PGRST_DB_SCHEMAS=public \
    -e PGRST_DB_ANON_ROLE=anon -e PGRST_JWT_SECRET="$secret" postgrest/postgrest >/dev/null
}
case "${1:-}" in
  up) down; docker network create school-test >/dev/null; school a 9101 9201 9301 & a=$!; school b 9102 9202 9302 & b=$!; wait $a; wait $b; echo "two test schools are up";;
  down) down;;
  *) echo "usage: $0 up|down"; exit 1;;
esac
