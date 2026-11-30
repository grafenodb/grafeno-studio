# Grafeno Studio as a container: the web build served by nginx (as an
# unprivileged user, on port 8080). With GRAFENO_URL, nginx also passes
# /v1 and /health to that engine, so the Studio and the engine share an
# origin and the engine needs no CORS setting; without it, the Studio asks
# for the engine's address when it opens.
#
#   docker build -f studio/docker/Dockerfile -t grafeno-studio studio
#   docker run -p 8080:8080 -e GRAFENO_URL=http://grafeno:7810 grafeno-studio

FROM node:24.11.1-alpine3.22 AS build
WORKDIR /studio
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.29.3-alpine3.22
LABEL org.opencontainers.image.title="Grafeno Studio" \
      org.opencontainers.image.description="The graphical interface of the Grafeno graph engine" \
      org.opencontainers.image.licenses="MIT OR Apache-2.0"
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --chmod=755 docker/40-grafeno-proxy.sh /docker-entrypoint.d/40-grafeno-proxy.sh
COPY --from=build /studio/dist /usr/share/nginx/html
EXPOSE 8080
