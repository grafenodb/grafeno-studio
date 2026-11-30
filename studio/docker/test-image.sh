#!/bin/sh
# Tests an image of the Studio: it serves the web build as an unprivileged
# user; without GRAFENO_URL it passes nothing on; with it, the engine's
# routes go there (a 502 here: no engine answers); a bad GRAFENO_URL stops it.
#
#   sh studio/docker/test-image.sh grafeno-studio:test
set -eu
image="$1"
fail() { echo "FAIL: $*" >&2; docker rm -f studio-test studio-proxy >/dev/null 2>&1 || true; exit 1; }
wait_up() {
    for _ in $(seq 1 30); do
        curl -fsS "http://127.0.0.1:$1/" >/dev/null 2>&1 && return 0
        sleep 1
    done
    docker logs "$2" >&2 || true
    fail "$2 did not answer on port $1"
}

test "$(docker run --rm --entrypoint id "$image" -u)" != 0 || fail "runs as root"

docker run -d --name studio-test -p 18080:8080 "$image" >/dev/null
wait_up 18080 studio-test
curl -fsS http://127.0.0.1:18080/ | grep -q "<title>Grafeno" || fail "index.html is not the Studio"
curl -fsS http://127.0.0.1:18080/explorer >/dev/null || fail "a path does not fall back to index.html"
code="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:18080/v1/about)"
test "$code" = 404 || fail "/v1 answers $code without GRAFENO_URL, not 404"
docker rm -f studio-test >/dev/null

docker run -d --name studio-proxy -p 18081:8080 -e GRAFENO_URL=http://127.0.0.1:9 "$image" >/dev/null
wait_up 18081 studio-proxy
code="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:18081/v1/about)"
test "$code" = 502 || fail "/v1 is not passed to GRAFENO_URL (got $code)"
docker rm -f studio-proxy >/dev/null

docker run -d --name studio-test -e GRAFENO_URL=grafeno:7810 "$image" >/dev/null
sleep 3
test "$(docker inspect -f '{{.State.Running}}' studio-test)" = false || fail "a bad GRAFENO_URL is taken"
docker rm -f studio-test >/dev/null
echo "image ok: $image"
