#!/bin/sh
# With GRAFENO_URL (http://grafeno:7810), nginx passes the engine's routes
# to it: the Studio then talks to its own origin. Without it, nothing is
# passed and the Studio asks for the engine's address.
set -eu
target=/etc/nginx/conf.d/grafeno-proxy.inc
url="${GRAFENO_URL:-}"
if [ -z "$url" ]; then
    # No engine here: its routes are not the Studio's pages.
    printf 'location /v1 { return 404; }
location = /health { return 404; }
' > "$target"
    exit 0
fi
case "$url" in
    http://*|https://*) ;;
    *) echo "GRAFENO_URL must start with http:// or https://: $url" >&2; exit 1 ;;
esac
url="${url%/}"
cat > "$target" <<EOF
location /v1 {
    proxy_pass $url;
    proxy_http_version 1.1;
    proxy_set_header Host \$proxy_host;
    proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto \$scheme;
    proxy_buffering off;
    proxy_read_timeout 3600s;
    client_max_body_size 0;
}
location = /health {
    proxy_pass $url;
}
EOF
echo "grafeno-studio: /v1 and /health go to $url"
