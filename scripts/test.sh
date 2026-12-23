#!/bin/sh
# Runs the end-to-end tests against a throwaway Postgres and Mailpit, removed afterwards.
set -eu
cd "$(dirname "$0")/.."

POSTGRES_IMAGE="${TEST_POSTGRES_IMAGE:-postgres:18-alpine}"
export TEST_POSTGRES_PORT="${TEST_POSTGRES_PORT:-3867}"
export TEST_SMTP_PORT="${TEST_SMTP_PORT:-3868}"
export TEST_INBOX_PORT="${TEST_INBOX_PORT:-3869}"
export TEST_STARTTLS_PORT="${TEST_STARTTLS_PORT:-3863}"
export TEST_TLS_PORT="${TEST_TLS_PORT:-3864}"
POSTGRES="mailwicket-test-postgres-$$"
MAILPIT="mailwicket-test-mailpit-$$"
STARTTLS="mailwicket-test-starttls-$$"
TLS="mailwicket-test-tls-$$"
CERTIFICATE="$(mktemp -d)"
export TEST_CERTIFICATE="$CERTIFICATE"

trap 'docker rm -f "$POSTGRES" "$MAILPIT" "$STARTTLS" "$TLS" >/dev/null 2>&1; rm -r "$CERTIFICATE"' EXIT INT TERM
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=sns.amazonaws.com" \
  -keyout "$CERTIFICATE/key.pem" -out "$CERTIFICATE/cert.pem" 2>/dev/null
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=localhost" \
  -addext "subjectAltName=DNS:localhost" \
  -keyout "$CERTIFICATE/smtp-key.pem" -out "$CERTIFICATE/smtp-cert.pem" 2>/dev/null
chmod -R a+rX "$CERTIFICATE"

mailpit_with_login() {
  docker run -d --name "$1" -p "127.0.0.1:$2:1025" -v "$CERTIFICATE:/tls:ro" \
    -e MP_SMTP_TLS_CERT=/tls/smtp-cert.pem -e MP_SMTP_TLS_KEY=/tls/smtp-key.pem \
    -e MP_SMTP_AUTH=shop:test-only -e "$3=true" \
    axllent/mailpit:v1.33.0 >/dev/null
}
mailpit_with_login "$STARTTLS" "$TEST_STARTTLS_PORT" MP_SMTP_REQUIRE_STARTTLS
mailpit_with_login "$TLS" "$TEST_TLS_PORT" MP_SMTP_REQUIRE_TLS
docker run -d --name "$MAILPIT" \
  -p "127.0.0.1:$TEST_SMTP_PORT:1025" -p "127.0.0.1:$TEST_INBOX_PORT:8025" \
  axllent/mailpit:v1.33.0 >/dev/null
docker run -d --name "$POSTGRES" -p "127.0.0.1:$TEST_POSTGRES_PORT:5432" \
  --tmpfs /var/lib/postgresql \
  -e PGDATA=/var/lib/postgresql/test \
  -e POSTGRES_PASSWORD=test-only \
  "$POSTGRES_IMAGE" >/dev/null

tries=0
until docker exec "$POSTGRES" pg_isready -q -h 127.0.0.1 -U postgres; do
  tries=$((tries + 1))
  [ "$tries" -lt 60 ] || { docker logs "$POSTGRES"; exit 1; }
  sleep 1
done

bun test server/test "$@"
