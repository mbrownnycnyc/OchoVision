FROM docker.io/nginxinc/nginx-unprivileged:1.31.7-alpine-slim@sha256:52c82c7ad265b75620673ffa0de1d9182a78121e05c5c993b3e076413bc6f69c
USER root
# Security fixes that Alpine has published since the base image was built.
RUN apk upgrade --no-cache
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY public/ /usr/share/nginx/html/
USER 101
EXPOSE 8080
HEALTHCHECK CMD wget -q -O /dev/null http://127.0.0.1:8080/ || exit 1
