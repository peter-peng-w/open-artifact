#!/usr/bin/env bash
#
# Sets this up on a fresh Ubuntu server (22.04 or later), and can be run again.
#
#   git clone https://github.com/peter-peng-w/open-artifact
#   cd open-artifact/deploy/standalone && sudo ./install.sh
#
# Before running it: point a domain at this server, open ports 80 and 443, and
# have an SMTP login ready (sign-in codes are sent by email). It asks for what it
# needs, writes it to .env, which only root can read, and never prints it.

set -euo pipefail
cd "$(dirname "$0")"

say() { printf '\n\033[1m%s\033[0m\n' "$1"; }
die() { printf '\n\033[31m%s\033[0m\n' "$1" >&2; exit 1; }
ask() { # ask VARIABLE "question" [default]
  local answer
  read -r -p "$2${3:+ [$3]}: " answer
  printf -v "$1" '%s' "${answer:-${3:-}}"
  [ -n "${!1}" ] || die "That one is needed. Run it again when you have it."
}
plain() { # nothing that would mean something else inside .env
  case "$1" in *[\'\\]* | *$'\n'*) die "A quote or a backslash in \"$2\" cannot be stored. Use a value without one." ;; esac
}

[ "$(id -u)" = 0 ] || die "Run it with sudo."
command -v apt-get >/dev/null || die "This script is for Ubuntu or Debian."

if [ -f .env ]; then
  say "Using the settings already in .env"
  DOMAIN="$(sed -n "s/^DOMAIN='\(.*\)'$/\1/p" .env)"
  OWNER="$(sed -n "s/^ADMIN_EMAILS='\(.*\)'$/\1/p" .env)"
else
  say "Settings"
  ask DOMAIN "Domain this will live at, for example artifacts.example.com"
  DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN%%/*}"
  [[ "$DOMAIN" =~ ^([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}$ ]] || die "\"$DOMAIN\" is not a domain name."
  ask OWNER "Your own email address, the first account"
  ask SMTP_HOST "SMTP server" smtp.resend.com
  ask SMTP_PORT "SMTP port" 587
  ask SMTP_USER "SMTP user name" resend
  read -r -s -p "SMTP password or API key (not shown): " SMTP_PASSWORD; echo
  [ -n "$SMTP_PASSWORD" ] || die "Without it nobody can sign in."
  ask MAIL_FROM "Address emails come from" "no-reply@$DOMAIN"
  for name in OWNER SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASSWORD MAIL_FROM; do plain "${!name}" "$name"; done

  umask 077
  cat > .env <<ENV
DOMAIN='$DOMAIN'
BASE_URL='https://$DOMAIN'
SESSION_SECRET='$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')'
ADMIN_EMAILS='$OWNER'
SIGNUP_MODE='invite-only'
SMTP_HOST='$SMTP_HOST'
SMTP_PORT='$SMTP_PORT'
SMTP_USER='$SMTP_USER'
SMTP_PASSWORD='$SMTP_PASSWORD'
MAIL_FROM='Artifacts <$MAIL_FROM>'
MAX_ARTIFACT_BYTES='20971520'
MAX_STORAGE_BYTES_PER_USER='5368709120'
ARTIFACT_CDN_HOSTS='cdn.jsdelivr.net,cdnjs.cloudflare.com,unpkg.com,cdn.plot.ly,cdn.tailwindcss.com,code.jquery.com,fonts.googleapis.com,fonts.gstatic.com'
ENV
  umask 022
fi

say "Checking that $DOMAIN points here"
points_to="$(getent ahostsv4 "$DOMAIN" | awk 'NR==1{print $1}')" || true
here="$(curl -fsS --max-time 10 https://checkip.amazonaws.com 2>/dev/null | tr -d '[:space:]')" || true
if [ -z "$points_to" ]; then
  die "$DOMAIN does not point anywhere yet. Add an A record${here:+ for $here}, wait a few minutes, and run this again."
elif [ -n "$here" ] && [ "$points_to" != "$here" ]; then
  echo "It points to $points_to, and this server is $here. If something like Cloudflare's proxy is in between, that is fine. Otherwise the certificate will not be issued."
fi

if [ "$(awk '/MemTotal/{print $2}' /proc/meminfo)" -lt 3000000 ] && [ -z "$(swapon --show --noheadings)" ]; then
  say "Adding 2 GB of swap, since memory is small"
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

if ! docker compose version >/dev/null 2>&1; then
  say "Installing Docker"
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker.io docker-compose-v2 >/dev/null
  systemctl enable --now docker >/dev/null 2>&1 || true
fi

say "Getting the app"
IMAGE="${IMAGE:-ghcr.io/peter-peng-w/open-artifact:latest}"
export IMAGE
if ! docker compose pull -q app 2>/dev/null; then
  echo "No ready-made image to download, so building it here. This takes several minutes."
  docker build -q -t "$IMAGE" ../.. >/dev/null || die "Building failed. Run: docker build ../..   to see why."
fi

say "Starting"
mkdir -p backups && chmod 700 backups
docker compose up -d --quiet-pull

for _ in $(seq 60); do
  if curl -fsS --max-time 5 "https://$DOMAIN/healthz" >/dev/null 2>&1; then
    say "It is running at https://$DOMAIN"
    echo "Open it and sign in as $OWNER now. Until somebody has signed in, the first"
    echo "person to do so gets the first account. After that it is by invitation only."
    exit 0
  fi
  sleep 3
done
docker compose ps
die "It started, but https://$DOMAIN does not answer. Check that ports 80 and 443 are open, then: docker compose logs --tail 50"
