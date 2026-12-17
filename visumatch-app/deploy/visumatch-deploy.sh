#!/usr/bin/env bash
#
# VisuMatch production deploy script (Ubuntu 24.04)
# ---------------------------------------------------------------------------
# Deploys: Vue frontend (static via nginx) + core-api (Fastify/Prisma/MySQL) +
# ai-service (FastAPI/faster-whisper). Internal ports stay on 127.0.0.1; only
# the public WEB_PORT is exposed.
#
# Run as root:
#   sudo bash deploy/visumatch-deploy.sh
#
# First-run only: extract the source tarball to APP_ROOT first, e.g.
#   sudo mkdir -p /opt/visumatch
#   sudo tar -xzf visumatch-src.tar.gz -C /opt/visumatch
#   sudo bash /opt/visumatch/visumatch-app/deploy/visumatch-deploy.sh
# ---------------------------------------------------------------------------
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
CONFIG_FILE="${CONFIG_FILE:-$SCRIPT_DIR/.env.production}"

log()  { echo -e "\n\033[1;36m==> $*\033[0m"; }
warn() { echo -e "\033[1;33m[warn] $*\033[0m"; }
fail() { echo -e "\033[1;31m[error] $*\033[0m" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || fail "Run this script as root (sudo)."
[ -f "$CONFIG_FILE" ] || fail "Config not found: $CONFIG_FILE"
[ -f "$PROJECT_DIR/core-api/package.json" ] || fail "Source not found under $PROJECT_DIR"

# shellcheck disable=SC1090
source "$CONFIG_FILE"

: "${APP_ROOT:?APP_ROOT missing}"
: "${APP_USER:?APP_USER missing}"
: "${WEB_PORT:?WEB_PORT missing}"
: "${API_PORT:?API_PORT missing}"
: "${AI_PORT:?AI_PORT missing}"
: "${DB_NAME:?DB_NAME missing}"
: "${DB_USER:?DB_USER missing}"

STORAGE_ROOT="${APP_ROOT}/storage"
HF_CACHE="${APP_ROOT}/hf-cache"
SECRETS_FILE="${APP_ROOT}/.secrets.env"

# ---------------------------------------------------------------------------
log "1/9 Installing system packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y \
  curl ca-certificates gnupg git tar openssl sudo \
  ffmpeg nginx mysql-server \
  python3 python3-venv python3-pip build-essential

# ---------------------------------------------------------------------------
log "2/9 Ensuring Node.js 22"
if ! command -v node >/dev/null 2>&1 || ! node -v | grep -qE '^v(22|24)\.'; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
NODE_BIN="$(command -v node)"
UVICORN_BIN="${PROJECT_DIR}/ai-service/venv/bin/uvicorn"
echo "node: $($NODE_BIN -v)  npm: $(npm -v)"

# ---------------------------------------------------------------------------
log "3/9 Creating app user and directories"
if ! id -u "$APP_USER" >/dev/null 2>&1; then
  useradd --system --home "$APP_ROOT" --shell /usr/sbin/nologin "$APP_USER"
fi
mkdir -p "$STORAGE_ROOT" "$HF_CACHE"
chown -R "$APP_USER:$APP_USER" "$APP_ROOT"

# ---------------------------------------------------------------------------
log "4/9 Preparing secrets"
if [ -f "$SECRETS_FILE" ]; then
  # shellcheck disable=SC1090
  source "$SECRETS_FILE"
fi
[ -n "${DB_PASS:-}" ]                 || DB_PASS="$(openssl rand -hex 16)"
[ -n "${JWT_SECRET:-}" ]              || JWT_SECRET="$(openssl rand -hex 32)"
[ -n "${ENCRYPTION_KEY:-}" ]          || ENCRYPTION_KEY="$(openssl rand -hex 32)"
[ -n "${INTERNAL_SERVICE_TOKEN:-}" ]  || INTERNAL_SERVICE_TOKEN="$(openssl rand -hex 24)"
[ -n "${BROLL_STREAM_SECRET:-}" ]     || BROLL_STREAM_SECRET="$(openssl rand -hex 32)"
[ -n "${ADMIN_PASSWORD:-}" ]          || ADMIN_PASSWORD="$(openssl rand -hex 12)"
umask 077
cat > "$SECRETS_FILE" <<EOF
DB_PASS="$DB_PASS"
JWT_SECRET="$JWT_SECRET"
ENCRYPTION_KEY="$ENCRYPTION_KEY"
INTERNAL_SERVICE_TOKEN="$INTERNAL_SERVICE_TOKEN"
BROLL_STREAM_SECRET="$BROLL_STREAM_SECRET"
ADMIN_PASSWORD="$ADMIN_PASSWORD"
EOF
chmod 600 "$SECRETS_FILE"

# ---------------------------------------------------------------------------
log "5/9 Configuring MySQL"
systemctl enable --now mysql
if ! mysql -uroot -e "SELECT 1" >/dev/null 2>&1; then
  fail "Cannot run 'mysql -uroot'. If MySQL root has a password, create the DB/user manually and re-run."
fi
mysql -uroot <<SQL
CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '${DB_USER}'@'127.0.0.1' IDENTIFIED BY '${DB_PASS}';
ALTER USER '${DB_USER}'@'127.0.0.1' IDENTIFIED BY '${DB_PASS}';
GRANT ALL PRIVILEGES ON \`${DB_NAME}\`.* TO '${DB_USER}'@'127.0.0.1';
FLUSH PRIVILEGES;
SQL

# ---------------------------------------------------------------------------
log "6/9 Writing environment files"
# Frontend: same-origin API through nginx (no CORS, no hardcoded IP).
cat > "$PROJECT_DIR/.env" <<EOF
VITE_API_URL=/api/v1
EOF

cat > "$PROJECT_DIR/core-api/.env" <<EOF
NODE_ENV=production
PORT=${API_PORT}
HOST=127.0.0.1
CORS_ORIGIN=${PUBLIC_ORIGIN}

DATABASE_URL="mysql://${DB_USER}:${DB_PASS}@127.0.0.1:3306/${DB_NAME}"
JWT_SECRET=${JWT_SECRET}
JWT_EXPIRES_IN=7d
ENCRYPTION_KEY=${ENCRYPTION_KEY}

SMTP_HOST=${SMTP_HOST}
SMTP_PORT=${SMTP_PORT}
SMTP_SECURE=${SMTP_SECURE}
SMTP_USER=${SMTP_USER}
SMTP_PASS=${SMTP_PASS}
MAIL_FROM="${MAIL_FROM}"

ADMIN_USERNAME=${ADMIN_USERNAME}
ADMIN_EMAIL=${ADMIN_EMAIL}
ADMIN_PASSWORD=${ADMIN_PASSWORD}

AI_SERVICE_URL=http://127.0.0.1:${AI_PORT}
INTERNAL_SERVICE_TOKEN=${INTERNAL_SERVICE_TOKEN}
MOCK_AI=false
STT_PROVIDER=local
HEAVY_QUEUE_MAX_LENGTH=5

BROLL_USER_AGENT="${BROLL_USER_AGENT}"
BROLL_STREAM_SECRET=${BROLL_STREAM_SECRET}
BROLL_STREAM_TOKEN_TTL_SEC=900

STORAGE_ROOT=${STORAGE_ROOT}
FFMPEG_PATH=/usr/bin/ffmpeg
FFPROBE_PATH=/usr/bin/ffprobe
EXPORT_RETENTION_HOURS=6
EXPORT_CONCURRENCY=1
EXPORT_WATERMARK_TEXT=VisuMatch
EXPORT_DEFAULT_RESOLUTION=720p
EXPORT_MAX_RESOLUTION=720p
EXPORT_MAX_DURATION_SEC=180
EXPORT_TIMEOUT_MS=600000
EXPORT_THREADS=2
EXPORT_PRESET=veryfast
EXPORT_LOW_PRIORITY=false
EXPORT_SYSTEMD_SCOPE=false

MIDTRANS_MOCK=${MIDTRANS_MOCK}
MIDTRANS_MODE=${MIDTRANS_MODE}
MIDTRANS_SERVER_KEY=${MIDTRANS_SERVER_KEY}
MIDTRANS_CLIENT_KEY=${MIDTRANS_CLIENT_KEY}
MIDTRANS_SNAP_URL=${MIDTRANS_SNAP_URL}
MIDTRANS_API_BASE=${MIDTRANS_API_BASE}
MIDTRANS_SNAP_BASE=${MIDTRANS_SNAP_BASE}
MIDTRANS_VERIFY_STATUS=${MIDTRANS_VERIFY_STATUS}
MIDTRANS_EXPIRY_MINUTES=${MIDTRANS_EXPIRY_MINUTES}
EOF

cat > "$PROJECT_DIR/ai-service/.env" <<EOF
HOST=127.0.0.1
PORT=${AI_PORT}
INTERNAL_SERVICE_TOKEN=${INTERNAL_SERVICE_TOKEN}
STORAGE_ROOT=${STORAGE_ROOT}
HF_HOME=${HF_CACHE}

WHISPER_MODEL=${WHISPER_MODEL}
WHISPER_DEVICE=cpu
WHISPER_COMPUTE_TYPE=int8
MAX_CONCURRENT_TRANSCRIBE=1
MOCK_MODE=false

LLM_MODEL=gemini-3.5-flash-lite
LLM_MODEL_CHECK_ON_STARTUP=true
EOF

chown "$APP_USER:$APP_USER" \
  "$PROJECT_DIR/.env" \
  "$PROJECT_DIR/core-api/.env" \
  "$PROJECT_DIR/ai-service/.env"
chmod 600 \
  "$PROJECT_DIR/core-api/.env" \
  "$PROJECT_DIR/ai-service/.env"

run_as_user() { sudo -H -u "$APP_USER" bash -c "$1"; }

# ---------------------------------------------------------------------------
log "7/9 Building frontend + core-api, migrating database"
echo "--- frontend install/build ---"
run_as_user "cd '$PROJECT_DIR' && (npm ci || npm install) && npm run build"

echo "--- core-api install/build/migrate/seed ---"
run_as_user "cd '$PROJECT_DIR/core-api' && (npm ci || npm install)"
run_as_user "cd '$PROJECT_DIR/core-api' && npx prisma generate"
run_as_user "cd '$PROJECT_DIR/core-api' && npm run build"
run_as_user "cd '$PROJECT_DIR/core-api' && npx prisma migrate deploy"
run_as_user "cd '$PROJECT_DIR/core-api' && npm run prisma:seed"

echo "--- ai-service venv/deps ---"
run_as_user "cd '$PROJECT_DIR/ai-service' && python3 -m venv venv"
run_as_user "cd '$PROJECT_DIR/ai-service' && venv/bin/pip install --upgrade pip wheel"
run_as_user "cd '$PROJECT_DIR/ai-service' && venv/bin/pip install -r requirements.txt"

# ---------------------------------------------------------------------------
log "8/9 Installing systemd services"
cat > /etc/systemd/system/visumatch-api.service <<'UNIT'
[Unit]
Description=VisuMatch Core API
After=network-online.target mysql.service
Wants=network-online.target

[Service]
Type=simple
User=@@APP_USER@@
Group=@@APP_USER@@
WorkingDirectory=@@CORE_DIR@@
Environment=NODE_ENV=production
ExecStart=@@NODE_BIN@@ dist/index.js
Restart=always
RestartSec=5
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
UNIT

cat > /etc/systemd/system/visumatch-ai.service <<'UNIT'
[Unit]
Description=VisuMatch AI Service (faster-whisper)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=@@APP_USER@@
Group=@@APP_USER@@
WorkingDirectory=@@AI_DIR@@
Environment=HF_HOME=@@HF_CACHE@@
Environment=PYTHONUNBUFFERED=1
ExecStart=@@UVICORN@@ app.main:app --host 127.0.0.1 --port @@AI_PORT@@ --workers 1
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT

sed -i \
  -e "s|@@APP_USER@@|${APP_USER}|g" \
  -e "s|@@CORE_DIR@@|${PROJECT_DIR}/core-api|g" \
  -e "s|@@AI_DIR@@|${PROJECT_DIR}/ai-service|g" \
  -e "s|@@NODE_BIN@@|${NODE_BIN}|g" \
  -e "s|@@UVICORN@@|${UVICORN_BIN}|g" \
  -e "s|@@HF_CACHE@@|${HF_CACHE}|g" \
  -e "s|@@AI_PORT@@|${AI_PORT}|g" \
  /etc/systemd/system/visumatch-api.service \
  /etc/systemd/system/visumatch-ai.service

# Nginx: serve the SPA and reverse-proxy the API (same origin).
cat > /etc/nginx/sites-available/visumatch <<'NGINX'
server {
    listen @@WEB_PORT@@;
    listen [::]:@@WEB_PORT@@;
    server_name _;

    root @@DIST@@;
    index index.html;
    client_max_body_size 600M;

    location /api/ {
        proxy_pass http://127.0.0.1:@@API_PORT@@;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_request_buffering off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }

    location = /health {
        proxy_pass http://127.0.0.1:@@API_PORT@@/health;
    }

    location /docs {
        proxy_pass http://127.0.0.1:@@API_PORT@@/docs;
        proxy_set_header Host $host;
    }

    location /storage/assets/ {
        alias @@STORAGE@@/assets/;
        add_header Cache-Control "public, max-age=86400";
    }

    location / {
        try_files $uri $uri/ /index.html;
    }
}
NGINX

sed -i \
  -e "s|@@WEB_PORT@@|${WEB_PORT}|g" \
  -e "s|@@API_PORT@@|${API_PORT}|g" \
  -e "s|@@DIST@@|${PROJECT_DIR}/dist|g" \
  -e "s|@@STORAGE@@|${STORAGE_ROOT}|g" \
  /etc/nginx/sites-available/visumatch

rm -f /etc/nginx/sites-enabled/default
ln -sf /etc/nginx/sites-available/visumatch /etc/nginx/sites-enabled/visumatch
nginx -t
systemctl enable nginx
systemctl restart nginx

systemctl daemon-reload
systemctl enable visumatch-api visumatch-ai
systemctl restart visumatch-api
systemctl restart visumatch-ai

# Best-effort host firewall (provider firewall still must allow WEB_PORT).
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
  ufw allow "${WEB_PORT}/tcp" >/dev/null 2>&1 || true
fi

# ---------------------------------------------------------------------------
log "9/9 Health check"
sleep 4
if curl -fsS "http://127.0.0.1:${API_PORT}/health" >/dev/null 2>&1; then
  echo "core-api  : OK (127.0.0.1:${API_PORT})"
else
  warn "core-api health not ready yet. Check: journalctl -u visumatch-api -n 80 --no-pager"
fi
if curl -fsS "http://127.0.0.1:${AI_PORT}/health" >/dev/null 2>&1; then
  echo "ai-service: OK (127.0.0.1:${AI_PORT})"
else
  warn "ai-service not ready (Whisper model may still be downloading). Check: journalctl -u visumatch-ai -n 80 --no-pager"
fi

cat <<EOF

────────────────────────────────────────────────────────────
 VisuMatch deployment finished
────────────────────────────────────────────────────────────
 Frontend : http://<SERVER_PUBLIC_IP>:${WEB_PORT}
 API docs : http://<SERVER_PUBLIC_IP>:${WEB_PORT}/docs
 Admin    : ${ADMIN_USERNAME} / ${ADMIN_PASSWORD}

 IMPORTANT: open TCP ${WEB_PORT} in the provider firewall/NAT.
 Ports ${API_PORT} and ${AI_PORT} stay on localhost.

 Services : systemctl status visumatch-api visumatch-ai nginx
 Logs     : journalctl -u visumatch-api -f
            journalctl -u visumatch-ai  -f
 Secrets  : ${SECRETS_FILE} (chmod 600)
────────────────────────────────────────────────────────────
EOF