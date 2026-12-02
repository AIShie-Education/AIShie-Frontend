#!/usr/bin/env bash
# Starts an agent runtime API + deterministic CI model server for E2E tests
# against the throwaway Core from scripts/ci-core.sh, and stops them again.
#
# By default it runs the pinned image from .github/runtime-image in Docker.
# Without Docker (e.g. local cross-repo verification), set RUNTIME_BIN to a
# built aishie-runtime binary (and optional RUNNER_ENTRY to runner/dist/index.js):
#
#   RUNTIME_BIN=../AIShie-Agent-Runtime/bin/aishie-runtime \
#   RUNNER_ENTRY=../AIShie-Agent-Runtime/runner/dist/index.js \
#   RUNTIME_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:15432/aishie_runtime_e2e?sslmode=disable \
#     scripts/ci-runtime.sh start
set -euo pipefail

here=$(cd "$(dirname "$0")/.." && pwd)
CORE_DIR=${CORE_DIR:-${RUNNER_TEMP:-${TMPDIR:-/tmp}}/aishie-ci-core}
DIR=${RUNTIME_DIR:-${RUNNER_TEMP:-${TMPDIR:-/tmp}}/aishie-ci-runtime}
DIR=${DIR//\/\//\/}
PORT=${RUNTIME_API_PORT:-9091}
RUNNER_PORT=${RUNTIME_RUNNER_PORT:-9093}
MODEL_PORT=${E2E_MODEL_PORT:-9092}
CONTAINER=${RUNTIME_CONTAINER:-aishie-ci-runtime}
DATABASE_URL=${RUNTIME_DATABASE_URL:-postgres://postgres:postgres@127.0.0.1:5432/aishie_runtime_e2e?sslmode=disable}
export DATABASE_URL

fail() { echo "ci-runtime: $*" >&2; exit 1; }
in_actions() { [ "${GITHUB_ACTIONS:-}" = true ]; }

if [ -n "${RUNTIME_BIN:-}" ]; then
  mode=binary
  [ -x "$RUNTIME_BIN" ] || fail "RUNTIME_BIN=$RUNTIME_BIN is not a program"
else
  IMAGE=${RUNTIME_IMAGE:-$(grep -v -e '^#' -e '^[[:space:]]*$' "$here/.github/runtime-image" | tail -n 1)}
  [ -n "$IMAGE" ] || fail ".github/runtime-image names no image"
  case "$IMAGE" in
    release:*)
      mode=release
      RELEASE_TAG=${IMAGE#release:}
      RUNTIME_BIN="$DIR/bin/aishie-agent-runtime"
      ;;
    *)
      mode=docker
      ;;
  esac
fi

[ -f "$CORE_DIR/env" ] || fail "start the throwaway Core first: $CORE_DIR/env is missing"
# E2E_CORE_URL, E2E_ROOT_TOKEN, E2E_RUNTIME_AUDIENCE; no value is echoed.
# shellcheck disable=SC1090,SC1091
. "$CORE_DIR/env"
[ -n "${E2E_CORE_URL:-}" ] && [ -n "${E2E_ROOT_TOKEN:-}" ] && [ -n "${E2E_RUNTIME_AUDIENCE:-}" ] ||
  fail "the Core's env does not name its URL, root session and runtime audience"

base=${DATABASE_URL%%\?*}
query=${DATABASE_URL#"$base"}
dbname=${base##*/}
maint=${base%/*}/postgres$query
[[ $dbname =~ ^[a-z_][a-z0-9_]*$ ]] || fail "database name is not a plain lower-case name: $dbname"
[ "$dbname" != postgres ] || fail "use a scratch runtime database, not postgres"

runtime_cmd() {
  if [ "$mode" = binary ]; then
    KMS_KEY_ID="local:$DIR/secrets/kek/v1" SECRETS_DIR="$DIR/secrets" "$RUNTIME_BIN" "$@"
  else
    docker run --rm -i --network host --user "$(id -u):$(id -g)" \
      -v "$DIR/secrets:/secrets" -e DATABASE_URL -e 'KMS_KEY_ID=local:/secrets/kek/v1' \
      "$IMAGE" "$@"
  fi
}

unowned_agent() {
  curl -fsS --max-time 30 \
    -H "Authorization: Bearer $E2E_ROOT_TOKEN" \
    -H 'Content-Type: application/json' \
    -H "Idempotency-Key: ci-runtime-agent-$(openssl rand -hex 16)" \
    --data '{"kind":"agent","display_name":"E2E unowned course bot","hosting":"runtime"}' \
    "$E2E_CORE_URL/v1/actors" > "$DIR/unowned-agent.json"
  node -e 'const fs=require("fs"); const r=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); if(r.status!=="executed"||typeof r.result?.actor_id!=="string") process.exit(1); process.stdout.write(r.result.actor_id)' "$DIR/unowned-agent.json"
}

credential() {
  curl -fsS --max-time 30 \
    -H "Authorization: Bearer $E2E_ROOT_TOKEN" \
    -H 'Content-Type: application/json' \
    -H "Idempotency-Key: ci-runtime-$(openssl rand -hex 16)" \
    --data '{"label":"frontend provider privacy e2e","replace":true}' \
    "$E2E_CORE_URL/v1/services/agent_runtime/credentials" > "$DIR/credential.json"
  node -e 'const fs=require("fs"); const r=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); if(r.status!=="executed"||typeof r.result?.token!=="string") process.exit(1); process.stdout.write(r.result.token)' "$DIR/credential.json"
}

command_of() {
  if [ -r "/proc/$1/cmdline" ]; then
    tr '\0' ' ' <"/proc/$1/cmdline" | sed 's/ $//'
  else
    ps -o args= -p "$1" 2>/dev/null || true
  fi
}

is_runtime() {
  local want
  want=$(cat "$DIR/command" 2>/dev/null) || return 1
  [ -n "$want" ] && [ "$(command_of "$1")" = "$want" ]
}

running() {
  if [ -f "$DIR/pid" ]; then
    kill -0 "$(cat "$DIR/pid")" 2>/dev/null
  else
    [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null)" = true ]
  fi
}

start() {
  if [ -e "$DIR/pid" ] || [ -e "$DIR/container" ]; then
    fail "a runtime this script started is still recorded in $DIR: run scripts/ci-runtime.sh stop first"
  fi
  local rc=0
  curl -s -o /dev/null --max-time 2 "http://127.0.0.1:$PORT/runtime/api/v1/info" || rc=$?
  [ "$rc" = 7 ] || fail "something already listens on 127.0.0.1:$PORT"
  mkdir -p "$DIR"
  if [ "$mode" = release ]; then
    command -v gh >/dev/null 2>&1 || fail "gh CLI is required for release: pins in .github/runtime-image"
    local arch asset
    case "$(uname -m)" in
      x86_64|amd64) arch=amd64 ;;
      aarch64|arm64) arch=arm64 ;;
      *) fail "unsupported architecture $(uname -m) for Runtime release binary" ;;
    esac
    asset="aishie-agent-runtime-linux-$arch"
    rm -rf "${DIR:?}/bin" "${DIR:?}/runner"
    mkdir -p "$DIR/bin" "$DIR/runner"
    gh release download "$RELEASE_TAG" --repo AIShie-Education/AIShie-Agent-Runtime \
      --dir "$DIR/bin" --pattern "$asset" --pattern "aishie-agent-runtime-runner.tar.gz" --pattern "aishie-agent-runtime.sha256" --clobber
    (cd "$DIR/bin" && grep -E "  ($asset|aishie-agent-runtime-runner\\.tar\\.gz)\$" aishie-agent-runtime.sha256 | sha256sum -c -)
    chmod +x "$DIR/bin/$asset"
    tar -xzf "$DIR/bin/aishie-agent-runtime-runner.tar.gz" -C "$DIR/runner"
    RUNTIME_BIN="$DIR/bin/$asset"
    RUNNER_ENTRY="$DIR/runner/dist/index.js"
    mode=binary
  fi
  local unowned
  unowned=$(unowned_agent) || fail "Core did not register the unowned runtime agent"
  mkdir -p "$DIR/secrets/kek"
  : > "$DIR/runtime.log"
  mkdir -p "$DIR/secrets/school/keys"
  (umask 077 && printf 'e2e-not-a-secret\n' > "$DIR/secrets/school/keys/e2e")
  printf '[]\n' > "$DIR/model-rules.json"
  cat > "$DIR/runtime.yaml" <<EOF
runtime:
  tenants:
    ten_e2e:
      per_day: {answers: 1000}
  school:
    offers:
      - id: e2e
        label: E2E deterministic model
        adapter: openai_chat
        provider: openai
        model: e2e-model
        base_url: http://127.0.0.1:$MODEL_PORT/v1
        key_ref: secret://school/keys/e2e
        capabilities: {file_input: true}
EOF
  cat > "$DIR/unowned-agent.yaml" <<EOF
agent:
  id: e2e-unowned
  display_name: E2E unowned course bot
  tenant_id: ten_e2e
  core:
    base_url: $E2E_CORE_URL
    agent_id: $unowned
  model:
    adapter: openai_chat
    provider: openai
    model: e2e-model
    offer: e2e
    base_url: http://127.0.0.1:$MODEL_PORT/v1
    key_ref: secret://school/keys/e2e
    key_source: school
  budgets:
    per_agent_day: {answers: 100}
    per_asker_day: {answers: 20}
  tools:
    writes: false
EOF
  (umask 077 && openssl rand -base64 32 > "$DIR/secrets/kek/v1")
  local model_rc=0
  curl -s -o /dev/null --max-time 2 "http://127.0.0.1:$MODEL_PORT/v1/chat/completions" || model_rc=$?
  [ "$model_rc" = 7 ] || fail "something already listens on 127.0.0.1:$MODEL_PORT"
  E2E_MODEL_PORT=$MODEL_PORT E2E_MODEL_RULES="$DIR/model-rules.json" \
    nohup node "$here/scripts/ci-model-server.mjs" </dev/null > "$DIR/model.log" 2>&1 &
  echo "$!" > "$DIR/model.pid"

  local token
  token=$(credential) || fail "Core did not issue the runtime credential"
  rm -f "$DIR/credential.json"
  if in_actions; then echo "::add-mask::$token"; fi
  export E2E_SERVICE_CREDENTIAL=$token

  if [ "$(psql -X -At -d "$maint" -c "SELECT 1 FROM pg_database WHERE datname = '$dbname'")" != 1 ]; then
    psql -X -q -v ON_ERROR_STOP=1 -d "$maint" -c "CREATE DATABASE \"$dbname\""
    (umask 077 && printf '%s\n' "$DATABASE_URL" > "$DIR/created-db")
  fi
  runtime_cmd migrate up >/dev/null

  if [ "$mode" = binary ]; then
    local runner_bin=${RUNNER_BIN:-$(command -v node)}
    local runner_entry=${RUNNER_ENTRY:-runner/dist/index.js}
    printf '%s run\n' "$RUNTIME_BIN" > "$DIR/command"
    env \
      CONFIG="$DIR/runtime.yaml,$DIR/unowned-agent.yaml" \
      DATABASE_URL="$DATABASE_URL" \
      KMS_KEY_ID="local:$DIR/secrets/kek/v1" \
      SECRETS_DIR="$DIR/secrets" \
      CORE_BASE_URL="$E2E_CORE_URL" \
      CORE_BASE_URL_ALLOWLIST="$E2E_CORE_URL" \
      PUBLIC_URL="$E2E_CORE_URL" \
      CORE_SERVICE_CREDENTIAL="env://E2E_SERVICE_CREDENTIAL" \
      E2E_SERVICE_CREDENTIAL="$E2E_SERVICE_CREDENTIAL" \
      API_ADDR="127.0.0.1:$PORT" \
      API_AUDIENCE="$E2E_RUNTIME_AUDIENCE" \
      HTTP_ADDR="127.0.0.1:9090" \
      RUNNER_PORT="$RUNNER_PORT" \
      RUNNER_BIN="$runner_bin" \
      RUNNER_ENTRY="$runner_entry" \
      OCR=off OFFICE_PDF=off RENDITIONS=off \
      nohup "$RUNTIME_BIN" run </dev/null >>"$DIR/runtime.log" 2>&1 &
    echo $! > "$DIR/pid"
  else
    docker pull -q "$IMAGE" >/dev/null || fail "could not pull $IMAGE"
    # A leftover of a killed run only; a running one was refused above.
    docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
    docker run -d --name "$CONTAINER" --network host --user "$(id -u):$(id -g)" \
      -v "$DIR/secrets:/secrets" \
      -v "$DIR/runtime.yaml:/config/runtime.yaml:ro" \
      -v "$DIR/unowned-agent.yaml:/config/unowned-agent.yaml:ro" \
      -e 'CONFIG=/config/runtime.yaml,/config/unowned-agent.yaml' \
      -e DATABASE_URL \
      -e 'KMS_KEY_ID=local:/secrets/kek/v1' \
      -e 'SECRETS_DIR=/secrets' \
      -e "CORE_BASE_URL=$E2E_CORE_URL" \
      -e "CORE_BASE_URL_ALLOWLIST=$E2E_CORE_URL" \
      -e "PUBLIC_URL=$E2E_CORE_URL" \
      -e 'CORE_SERVICE_CREDENTIAL=env://E2E_SERVICE_CREDENTIAL' \
      -e E2E_SERVICE_CREDENTIAL \
      -e "API_ADDR=127.0.0.1:$PORT" \
      -e "API_AUDIENCE=$E2E_RUNTIME_AUDIENCE" \
      -e 'HTTP_ADDR=127.0.0.1:9090' \
      -e 'OCR=off' -e 'OFFICE_PDF=off' -e 'RENDITIONS=off' \
      "$IMAGE" run >/dev/null
    echo "$CONTAINER" > "$DIR/container"
  fi

  local i
  for i in $(seq 1 60); do
    if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/runtime/api/v1/info" >/dev/null 2>&1; then break; fi
    if ! running || [ "$i" = 60 ]; then
      if [ "$mode" = docker ]; then docker logs --tail 30 "$CONTAINER" >&2 || true; else tail -n 30 "$DIR/runtime.log" >&2 || true; fi
      fail "runtime did not come up on 127.0.0.1:$PORT"
    fi
    sleep 0.5
  done
  (
    umask 077
    printf "export E2E_RUNTIME_URL='%s'\nexport E2E_MODEL_URL='%s'\nexport E2E_MODEL_RULES='%s'\nexport E2E_UNOWNED_AGENT_ID='%s'\nexport E2E_SERVICE_CREDENTIAL='%s'\n" \
      "http://127.0.0.1:$PORT" "http://127.0.0.1:$MODEL_PORT/v1" "$DIR/model-rules.json" "$unowned" "$token" >> "$CORE_DIR/env"
  )
  if in_actions; then
    {
      printf 'E2E_RUNTIME_URL=%s\n' "http://127.0.0.1:$PORT"
      printf 'E2E_MODEL_URL=%s\n' "http://127.0.0.1:$MODEL_PORT/v1"
      printf 'E2E_MODEL_RULES=%s\n' "$DIR/model-rules.json"
      printf 'E2E_UNOWNED_AGENT_ID=%s\n' "$unowned"
      printf 'E2E_SERVICE_CREDENTIAL=%s\n' "$token"
    } >> "$GITHUB_ENV"
  fi
  unset token
  echo "Runtime is up on http://127.0.0.1:$PORT; its scratch database is $dbname"
}

stop() {
  local pid i
  if [ -f "$DIR/pid" ]; then
    pid=$(cat "$DIR/pid")
    if is_runtime "$pid"; then
      kill "$pid" 2>/dev/null || true
      for i in $(seq 1 40); do is_runtime "$pid" || break; sleep 0.5; done
      if is_runtime "$pid"; then kill -9 "$pid" 2>/dev/null || true; fi
      echo "stopped runtime ($pid)"
    fi
    rm -f "$DIR/pid" "$DIR/command"
  fi
  if [ -f "$DIR/container" ]; then
    local container
    container=$(cat "$DIR/container")
    docker logs "$container" >> "$DIR/runtime.log" 2>&1 || true
    docker rm -f "$container" >/dev/null 2>&1 || true
    rm -f "$DIR/container"
  fi
  if [ -f "$DIR/created-db" ]; then
    psql -X -q -d "$maint" -c "DROP DATABASE IF EXISTS \"$dbname\" WITH (FORCE)"
    rm -f "$DIR/created-db"
  fi
  if [ -f "$DIR/model.pid" ]; then
    local model_pid
    model_pid=$(cat "$DIR/model.pid")
    kill "$model_pid" >/dev/null 2>&1 || true
    rm -f "$DIR/model.pid"
  fi
  rm -f "$DIR/credential.json" "$DIR/unowned-agent.json"
}

case ${1:-} in
  start) start ;;
  stop) stop ;;
  *) echo "usage: scripts/ci-runtime.sh start|stop" >&2; exit 2 ;;
esac
