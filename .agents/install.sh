#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

# 1. Install workspace dependencies without mutating pnpm-workspace.yaml
PNPM_CONFIG_STRICT_DEP_BUILDS=false pnpm install --frozen-lockfile

for script in node_modules/.pnpm/esbuild@*/node_modules/esbuild/install.js; do
  if [ -f "$script" ]; then
    node "$script"
  fi
done

# 2. Ensure non-interactive bash shells load ~/.bashrc exports
touch "$HOME/.bashrc"
sed -i '/case \$- in/,/esac/d' "$HOME/.bashrc" 2>/dev/null || true

# 3. Provision a local user-owned PostgreSQL instance when no external DATABASE_URL is configured
PG_USER="$(id -un)"
LOCAL_DB_URL="postgresql://${PG_USER}@127.0.0.1:5432/outreach"

if [ -z "${DATABASE_URL:-}" ] || [ "$DATABASE_URL" = "$LOCAL_DB_URL" ]; then
  PG_BIN="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -n1 || true)"
  if [ -z "$PG_BIN" ] || [ ! -x "$PG_BIN/initdb" ]; then
    if command -v sudo >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
      sudo apt-get update -qq
      sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql postgresql-client
      PG_BIN="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -n1 || true)"
    fi
  fi

  if [ -n "$PG_BIN" ] && [ -x "$PG_BIN/initdb" ]; then
    PG_DATA="$HOME/.local/share/postgresql/data"
    PG_RUN="$HOME/.local/share/postgresql/run"
    PG_LOG="$HOME/.local/share/postgresql/postgres.log"

    mkdir -p "$PG_RUN"
    if [ ! -f "$PG_DATA/PG_VERSION" ]; then
      mkdir -p "$PG_DATA"
      "$PG_BIN/initdb" -D "$PG_DATA" --auth=trust --encoding=UTF8 --no-instructions
      echo "unix_socket_directories = '$PG_RUN'" >> "$PG_DATA/postgresql.conf"
      echo "listen_addresses = '127.0.0.1'" >> "$PG_DATA/postgresql.conf"
    fi

    if ! "$PG_BIN/pg_ctl" -D "$PG_DATA" status >/dev/null 2>&1; then
      "$PG_BIN/pg_ctl" -D "$PG_DATA" -l "$PG_LOG" -w start
    fi

    "$PG_BIN/psql" -h 127.0.0.1 -U "$PG_USER" -d postgres -tc "SELECT 1 FROM pg_database WHERE datname = 'outreach'" | grep -q 1 \
      || "$PG_BIN/createdb" -h 127.0.0.1 -U "$PG_USER" outreach

    grep -qxF "export PATH=\"$PG_BIN:\$PATH\"" "$HOME/.bashrc" \
      || echo "export PATH=\"$PG_BIN:\$PATH\"" >> "$HOME/.bashrc"
    grep -qxF "export DATABASE_URL=\"\${DATABASE_URL:-$LOCAL_DB_URL}\"" "$HOME/.bashrc" \
      || echo "export DATABASE_URL=\"\${DATABASE_URL:-$LOCAL_DB_URL}\"" >> "$HOME/.bashrc"

    export PATH="$PG_BIN:$PATH"
    export DATABASE_URL="${DATABASE_URL:-$LOCAL_DB_URL}"
  fi
fi

# 4. Generate a stable per-environment local SESSION_SECRET when unset
SECRET_DIR="$HOME/.local/share/outreach"
SECRET_FILE="$SECRET_DIR/session_secret"
if [ -z "${SESSION_SECRET:-}" ]; then
  mkdir -p "$SECRET_DIR"
  if [ ! -f "$SECRET_FILE" ]; then
    (
      umask 077
      node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))' > "$SECRET_FILE"
    )
  fi
  SESSION_EXPORT='[ -f "$HOME/.local/share/outreach/session_secret" ] && export SESSION_SECRET="${SESSION_SECRET:-$(cat "$HOME/.local/share/outreach/session_secret")}"'
  grep -qxF "$SESSION_EXPORT" "$HOME/.bashrc" || echo "$SESSION_EXPORT" >> "$HOME/.bashrc"
  export SESSION_SECRET="$(cat "$SECRET_FILE")"
fi

# 5. Apply Drizzle schema when DATABASE_URL is available
if [ -n "${DATABASE_URL:-}" ]; then
  pnpm --filter @workspace/db run push-force
fi

# 6. Install Playwright Chromium for browser regression tests
pnpm --filter @workspace/outreach-web exec playwright install chromium
