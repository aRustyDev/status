#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

source_repo="${1:?pass a local cHook0f repository containing the pinned Aethersprite candidate}"
commit=70fa04dc4fa89b265cc37daec29bd7454325fb61
image=sha256:57c72fd2a128e416c7fcc499958864df5301e940bca0a56f58fddf30ffc07777
git -C "$source_repo" cat-file -e "$commit^{commit}"
docker image inspect "$image" >/dev/null

scratch="$(mktemp -d "${TMPDIR:-/tmp}/deja-aethersprite.XXXXXX")"
container=''
label="org.deja.aethersprite-local=$(basename "$scratch")"
cleanup() {
  local status=$? remaining
  trap - EXIT
  if [[ -n "$container" ]]; then
    if ! docker rm -f -v "$container" >/dev/null ||
       ! remaining="$(docker ps -aq --filter "label=$label")" || [[ -n "$remaining" ]]; then status=1; fi
  fi
  if ! rm -rf -- "$scratch" || [[ -e "$scratch" ]]; then status=1; fi
  if [[ "$status" = 0 ]]; then
    printf '%s\n' '{"check":"transport-fixture-removed","container":true,"scratch":true}'
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

git -C "$source_repo" archive "$commit" -- experiments/outbound-hosted experiments/outbound-local | tar -x -C "$scratch"
transport="$scratch/experiments/outbound-hosted"
(cd "$transport" && npm ci --omit=dev --ignore-scripts --prefer-offline --no-audit --no-fund) >&2

password="$(openssl rand -hex 20)"
container="$(POSTGRES_PASSWORD="$password" docker run --detach --pull=never --label "$label" \
  --env POSTGRES_PASSWORD --env POSTGRES_USER=fixture --env POSTGRES_DB=origin \
  --tmpfs /var/lib/postgresql/data --publish 127.0.0.1::5432 "$image")"

ready=0
for ((i=0; i<60; i++)); do
  if docker exec "$container" pg_isready -q -h 127.0.0.1 -U fixture -d origin; then ready=1; break; fi
  sleep 0.25
done
test "$ready" = 1
docker exec "$container" psql -X -v ON_ERROR_STOP=1 -U fixture -d origin -c 'CREATE DATABASE receiver' >/dev/null
port="$(docker port "$container" 5432/tcp)"
[[ "$port" =~ ^127\.0\.0\.1:[0-9]+$ ]]

printf '{"check":"transport-source-pin","commit":"%s","image":"%s"}\n' "$commit" "$image"
DEJA_FIXTURE_TRANSPORT="$transport" DEJA_FIXTURE_PORT="${port##*:}" DEJA_FIXTURE_PASSWORD="$password" npm run bootstrap:deja
