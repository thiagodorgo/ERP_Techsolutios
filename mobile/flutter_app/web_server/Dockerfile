FROM public.ecr.aws/docker/library/nginx:1.27-alpine@sha256:65645c7bb6a0661892a8b03b89d0743208a18dd2f3f17a54ef4b76fb8e2f2a10

ARG AUTHORITY_WEB_ORIGIN
ARG API_BASE_URL
ARG PORTAL_BASE_URL

COPY nginx.conf.template /etc/nginx/conf.d/default.conf
COPY security-headers.conf.template /tmp/security-headers.conf.template

RUN set -eu; \
    require_origin() { \
      if ! printf '%s' "$2" | LC_ALL=C grep -Eq '^https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[1-9][0-9]{0,4})?$' \
        || [ "$(printf '%s' "$2" | wc -l)" -ne 0 ]; then \
        printf '%s exige uma origem HTTPS (esquema, host e porta opcional), sem barra nem caminho.\n' "$1" >&2; \
        exit 1; \
      fi; \
    }; \
    require_origin 'AUTHORITY_WEB_ORIGIN (Q-P1)' "${AUTHORITY_WEB_ORIGIN:-}"; \
    require_origin API_BASE_URL "${API_BASE_URL:-}"; \
    require_origin PORTAL_BASE_URL "${PORTAL_BASE_URL:-}"; \
    envsubst '${API_BASE_URL} ${PORTAL_BASE_URL}' \
      < /tmp/security-headers.conf.template > /etc/nginx/security-headers.conf; \
    nginx -t

COPY build/web/ /usr/share/nginx/html/
RUN test -s /usr/share/nginx/html/index.html && \
    test -s /usr/share/nginx/html/main.dart.js && \
    test -s /usr/share/nginx/html/flutter_bootstrap.js && \
    test -s /usr/share/nginx/html/sw.js && \
    test -z "$(find /usr/share/nginx/html -type f -iname '*.map' -print)"

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=4s --start-period=10s --retries=3 \
    CMD wget -qO- http://127.0.0.1:8080/ >/dev/null
