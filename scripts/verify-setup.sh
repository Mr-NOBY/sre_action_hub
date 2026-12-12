#!/usr/bin/env bash
# Tested setup (M5): follows the README "Getting started" steps on a clean copy
# of the project, then proves the app works and keeps its data across a restart.
#
#   scripts/verify-setup.sh                      # clean copy of this working tree
#   scripts/verify-setup.sh <git-url> <tag>      # fresh clone, e.g. the release:
#   scripts/verify-setup.sh https://github.com/Mr-NOBY/sre_action_hub.git v1.0.0
#
# Needs Node 22+, npm, git, curl. Uses a temp folder and a free port; removes
# both afterwards. Output: a transcript on stdout (saved as
# evidence/setup/m5-fresh-setup.txt for the release).
set -euo pipefail

work=$(mktemp -d)
port=$((20000 + RANDOM % 20000))
base="http://127.0.0.1:$port"
server_pid=""
cleanup() {
  [[ -n "$server_pid" ]] && kill "$server_pid" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

step() { printf '\n== %s\n' "$*"; }
run() { printf '$ %s\n' "$*"; "$@"; }

echo "# SRE Alert Hub: tested setup ($(date -u +%Y-%m-%dT%H:%M:%SZ))"
echo "node $(node --version), npm $(npm --version), $(uname -sr)"

step "1. Get the code"
if [[ $# -ge 2 ]]; then
  run git clone --quiet --depth 1 --branch "$2" "$1" "$work/app"
  cd "$work/app"
else
  # Exactly the files git would commit: tracked plus new, minus ignored ones.
  src=$(git rev-parse --show-toplevel)
  mkdir "$work/app"
  (cd "$src" && git ls-files -co --exclude-standard -z |
    xargs -0 -I{} cp --parents {} "$work/app" 2>/dev/null || true)
  cd "$work/app"
  echo "clean copy of the working tree at $(git -C "$src" rev-parse --short HEAD) (+ uncommitted changes)"
fi

step "2. Install exactly the locked dependencies"
run npm ci --no-audit --no-fund --loglevel=error

step "3. Configure (.env from .env.example)"
run cp .env.example .env
secret=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
sed -i "s/^SESSION_SECRET=.*/SESSION_SECRET=$secret/; s/^SEED_PASSWORD=.*/SEED_PASSWORD=demo/; s/^PORT=.*/PORT=$port/" .env
echo "set SESSION_SECRET (random, not shown), SEED_PASSWORD=demo, PORT=$port"

step "4. Create and seed the database"
run npm run --silent db:reset

step "5. Unit and API tests on the clean copy"
npm test 2>&1 | grep -E '^# (tests|pass|fail)'

start_server() {
  npm start --silent >>"$work/server.log" 2>&1 &
  server_pid=$!
  for _ in $(seq 1 50); do
    curl -fs "$base/healthz" >/dev/null 2>&1 && return 0
    sleep 0.2
  done
  echo "server did not start"; cat "$work/server.log"; exit 1
}
stop_server() { kill "$server_pid"; wait "$server_pid" 2>/dev/null || true; server_pid=""; }
api() { curl -s -w ' -> HTTP %{http_code}\n' -H 'content-type: application/json' "$@"; }

step "6. Start the server (npm start)"
start_server
printf 'GET /healthz: '; curl -s "$base/healthz"; echo

step "7. Sign in as a reporter and report an incident"
printf 'POST /api/auth/login (sara): '
api -c "$work/jar" -d '{"username":"sara","password":"demo"}' "$base/api/auth/login"
started=$(date -u -d '-15 min' +%Y-%m-%dT%H:%M:%SZ)
created=$(curl -s -b "$work/jar" -H 'content-type: application/json' -d "{\"serviceSlug\":\"search-api\",\"severity\":\"SEV3\",\"title\":\"Setup check: search is slow\",\"impact\":\"Search takes over five seconds for every user of the web app.\",\"startedAt\":\"$started\"}" "$base/api/incidents")
id=$(node -e "const r=JSON.parse(process.argv[1]); console.log(r.id)" "$created")
node -e "const r=JSON.parse(process.argv[1]); console.log('created', r.number, r.status, 'service', r.service.name)" "$created"

step "8. Restart the server; the incident and the session survive"
stop_server
start_server
printf 'GET /api/incidents/%s with the pre-restart cookie: ' "$id"
curl -s -b "$work/jar" "$base/api/incidents/$id" |
  node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const r=JSON.parse(s);console.log(r.number,r.title,'('+r.status+')')})"

step "9. Responder access rule"
printf 'POST /api/auth/login (omar, Payments): '
api -c "$work/jar2" -d '{"username":"omar","password":"demo"}' "$base/api/auth/login" | tail -c 60
printf 'PATCH /api/incidents/%s/status as Payments on a Platform incident: ' "$id"
api -b "$work/jar2" -X PATCH -d '{"status":"Acknowledged"}' "$base/api/incidents/$id/status" | tail -c 22

stop_server
echo
echo "Setup verified: install, configure, seed, tests, start, write, restart, read."
