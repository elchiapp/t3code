#!/usr/bin/env bash
# Reproducible hardened Docker build, install, deploy, rollback, and fresh-host
# bootstrap script for the self-hosted T3 push relay (zero npm dependencies).
set -euo pipefail

DOCKER_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SRC_DIR="$(cd -- "$DOCKER_DIR/.." && pwd)"

CONTAINER_DIR="${CONTAINER_DIR:-/var/lib/t3-push-relay}"
CONTAINER_NAME="${CONTAINER_NAME:-t3-push-relay}"
SERVICE_NAME="${SERVICE_NAME:-t3-push-relay.service}"
CERT_SERVICE_NAME="${CERT_SERVICE_NAME:-t3-push-relay-cert-renew.service}"
CERT_TIMER_NAME="${CERT_TIMER_NAME:-t3-push-relay-cert-renew.timer}"
EXTRA_MOUNT_UNIT="${EXTRA_MOUNT_UNIT:-}"
MOUNT_PATH="${MOUNT_PATH:-$CONTAINER_DIR}"
CONTAINER_UID="${CONTAINER_UID:-10021}"
CONTAINER_GID="${CONTAINER_GID:-10021}"
TAILSCALE_IP="${TAILSCALE_IP:-}"
TAILSCALE_FQDN="${TAILSCALE_FQDN:-}"

require_root() {
  if [[ $EUID -ne 0 ]]; then
    echo "This command requires root. Run with: sudo $0 $*" >&2
    exit 1
  fi
}

require_tool() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required tool: $1" >&2
    exit 1
  fi
}

detect_tailscale() {
  if [[ -z "$TAILSCALE_IP" && $(command -v tailscale || true) ]]; then
    TAILSCALE_IP="$(tailscale ip -4 2>/dev/null | head -n1 || true)"
  fi
  if [[ -z "$TAILSCALE_FQDN" && $(command -v tailscale || true) ]]; then
    TAILSCALE_FQDN="$(tailscale status --json 2>/dev/null | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d.get("Self",{}).get("DNSName","").rstrip("."))' 2>/dev/null || true)"
  fi
  if [[ -z "$TAILSCALE_IP" || -z "$TAILSCALE_FQDN" ]]; then
    echo "Could not detect Tailscale IPv4/FQDN automatically; set TAILSCALE_IP and TAILSCALE_FQDN." >&2
    exit 1
  fi
}

cmd_build() {
  require_root build
  require_tool docker
  if docker image inspect local/t3-push-relay:current >/dev/null 2>&1; then
    docker tag local/t3-push-relay:current local/t3-push-relay:previous
  fi
  local stage
  stage="$(mktemp -d)"
  trap 'rm -rf "${stage:-}"' RETURN
  cp -a "$SRC_DIR/relay.mjs" "$stage/relay.mjs"
  echo "=== Building hardened local/t3-push-relay:current (npm stripped) ==="
  docker build -f "$DOCKER_DIR/Dockerfile" -t local/t3-push-relay:current "$stage"
}

cmd_install() {
  require_root install
  require_tool systemctl
  detect_tailscale

  echo "=== Installing hardened t3-push-relay into $CONTAINER_DIR ($TAILSCALE_IP / $TAILSCALE_FQDN) ==="
  mkdir -p "$CONTAINER_DIR/data"
  chmod 0750 "$CONTAINER_DIR"
  chown root:root "$CONTAINER_DIR"
  chmod 0700 "$CONTAINER_DIR/data"
  chown -R "${CONTAINER_UID}:${CONTAINER_GID}" "$CONTAINER_DIR/data"

  install -m 0644 -o root -g root "$DOCKER_DIR/compose.yaml" "$CONTAINER_DIR/compose.yaml"
  cat > "$CONTAINER_DIR/.env" <<ENVEOF
T3_PUSH_RELAY_CONTAINER_DIR=$CONTAINER_DIR
T3_PUSH_RELAY_CONTAINER_NAME=$CONTAINER_NAME
T3_PUSH_RELAY_BIND_IP=$TAILSCALE_IP
ENVEOF
  chmod 0644 "$CONTAINER_DIR/.env"
  chown root:root "$CONTAINER_DIR/.env"

  local extra_req=""
  if [[ -n "$EXTRA_MOUNT_UNIT" ]]; then
    extra_req=" ${EXTRA_MOUNT_UNIT}"
  fi

  local tmp_svc tmp_cert
  tmp_svc="$(mktemp)"
  tmp_cert="$(mktemp)"
  trap 'rm -f "${tmp_svc:-}" "${tmp_cert:-}"' RETURN

  sed \
    -e "s|__CONTAINER_DIR__|${CONTAINER_DIR}|g" \
    -e "s|__MOUNT_PATH__|${MOUNT_PATH}|g" \
    -e "s|__TAILSCALE_IP__|${TAILSCALE_IP}|g" \
    -e "s|__EXTRA_REQUIRES__|${extra_req}|g" \
    "$DOCKER_DIR/t3-push-relay.service.template" > "$tmp_svc"

  sed \
    -e "s|__CONTAINER_DIR__|${CONTAINER_DIR}|g" \
    -e "s|__MOUNT_PATH__|${MOUNT_PATH}|g" \
    -e "s|__TAILSCALE_FQDN__|${TAILSCALE_FQDN}|g" \
    -e "s|__CONTAINER_UID__|${CONTAINER_UID}|g" \
    -e "s|__CONTAINER_GID__|${CONTAINER_GID}|g" \
    -e "s|__CONTAINER_NAME__|${CONTAINER_NAME}|g" \
    -e "s|__EXTRA_REQUIRES__|${extra_req}|g" \
    "$DOCKER_DIR/t3-push-relay-cert-renew.service.template" > "$tmp_cert"

  install -m 0644 -o root -g root "$tmp_svc" "/etc/systemd/system/${SERVICE_NAME}"
  install -m 0644 -o root -g root "$tmp_cert" "/etc/systemd/system/${CERT_SERVICE_NAME}"
  install -m 0644 -o root -g root "$DOCKER_DIR/t3-push-relay-cert-renew.timer" "/etc/systemd/system/${CERT_TIMER_NAME}"

  systemctl daemon-reload
  systemctl enable "$SERVICE_NAME" "$CERT_TIMER_NAME"
}

cmd_deploy() {
  require_root deploy
  cmd_build
  cmd_install
  systemctl restart "$SERVICE_NAME"
  cmd_health
}

cmd_rollback() {
  require_root rollback
  require_tool docker
  if ! docker image inspect local/t3-push-relay:previous >/dev/null 2>&1; then
    echo "No local/t3-push-relay:previous image found." >&2
    exit 1
  fi
  docker tag local/t3-push-relay:previous local/t3-push-relay:current
  systemctl restart "$SERVICE_NAME"
  cmd_health
}

cmd_bootstrap() {
  require_root bootstrap
  cmd_build
  cmd_install
  if [[ ! -f "$CONTAINER_DIR/data/tls.crt" || ! -f "$CONTAINER_DIR/data/tls.key" ]]; then
    systemctl start "$CERT_SERVICE_NAME" || true
  fi
  systemctl start "$CERT_TIMER_NAME"
  if [[ ! -f "$CONTAINER_DIR/data/config.json" || ! -f "$CONTAINER_DIR/data/apns.p8" ]]; then
    echo "Place config.json and apns.p8 (0600, owned by ${CONTAINER_UID}:${CONTAINER_GID}) in $CONTAINER_DIR/data/, then run:"
    echo "  sudo systemctl start $SERVICE_NAME"
    return 0
  fi
  systemctl start "$SERVICE_NAME"
  cmd_health
}

cmd_health() {
  require_tool curl
  detect_tailscale
  curl -fsS --max-time 5 "https://${TAILSCALE_FQDN}:8448/health" && echo ""
  if command -v docker >/dev/null 2>&1 && [[ $EUID -eq 0 || -w /var/run/docker.sock ]]; then
    docker ps --filter "name=${CONTAINER_NAME}" --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'
  fi
}

cmd_status() {
  systemctl status --no-pager "$SERVICE_NAME" "$CERT_TIMER_NAME" || true
  if command -v docker >/dev/null 2>&1 && [[ $EUID -eq 0 || -w /var/run/docker.sock ]]; then
    docker ps -a --filter "name=${CONTAINER_NAME}" --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'
  fi
}

cmd_logs() {
  require_root logs
  require_tool docker
  docker logs --tail "${1:-100}" "$CONTAINER_NAME"
}

usage() {
  cat <<USAGE
Usage: $(basename "$0") <build|install|deploy|rollback|bootstrap|status|health|logs>

Environment overrides:
  CONTAINER_DIR     Host storage dir (default: /var/lib/t3-push-relay)
  CONTAINER_NAME    Docker container name (default: t3-push-relay)
  SERVICE_NAME      systemd unit name (default: t3-push-relay.service)
  TAILSCALE_IP      Tailscale IPv4 bind address (auto-detected via tailscale ip -4)
  TAILSCALE_FQDN    Tailscale MagicDNS hostname (auto-detected via tailscale status)
  EXTRA_MOUNT_UNIT  Optional systemd mount unit (e.g. turing-data.service)
  MOUNT_PATH        Optional RequiresMountsFor path (default: CONTAINER_DIR)
USAGE
}

case "${1:-}" in
  build)     shift; cmd_build "$@" ;;
  install)   shift; cmd_install "$@" ;;
  deploy)    shift; cmd_deploy "$@" ;;
  rollback)  shift; cmd_rollback "$@" ;;
  bootstrap) shift; cmd_bootstrap "$@" ;;
  status)    shift; cmd_status "$@" ;;
  health)    shift; cmd_health "$@" ;;
  logs)      shift; cmd_logs "$@" ;;
  -h|--help|"") usage ;;
  *)         echo "Unknown command: $1" >&2; usage >&2; exit 1 ;;
esac
