# Stage 1: Build static ffuf binary for authorized web discovery
FROM golang:1.25-alpine AS tools
RUN apk add --no-cache git ca-certificates
RUN CGO_ENABLED=0 GOOS=linux go install -trimpath -ldflags="-s -w" github.com/ffuf/ffuf/v2@v2.1.0

# Stage 2: Minimal non-root Aporia authorized security research sandbox
FROM alpine:3.20
RUN apk add --no-cache \
      ca-certificates \
      curl \
      python3 \
      jq \
      nmap \
      nmap-scripts \
      netcat-openbsd \
      bind-tools \
    && apk add --no-cache --virtual .build-deps \
      gcc \
      musl-dev \
      python3-dev \
      py3-pip \
    && pip install --no-cache-dir --break-system-packages \
      requests \
      beautifulsoup4 \
      pycryptodome \
    && apk del .build-deps \
    && adduser -D -u 10001 -h /home/aporia aporia \
    && mkdir -p /workspace \
    && chown -R aporia:aporia /workspace

COPY --from=tools /go/bin/ffuf /usr/local/bin/ffuf

WORKDIR /workspace
USER 10001:10001
ENV HOME=/home/aporia
CMD ["sh"]
