# Aporia Sandbox Image (`aporia-sandbox:v1.0`)

Minimal non-root Linux container image for authorized security research tool execution via Go `executor.DockerRunner`.

## Included Tools
- `curl`, `python3` (with `requests`, `beautifulsoup4`, `pycryptodome`), `jq`
- `nmap` (`nmap-scripts`), `netcat-openbsd` (`nc`), `bind-tools` (`dig`)
- `ffuf` (v2.1.0, statically compiled)

## Build
```sh
docker build -t aporia-sandbox:v1.0 -f docker/sandbox/Dockerfile .
```

## Usage with Aporia
```sh
APORIA_SANDBOX_IMAGE=aporia-sandbox:v1.0 aporia serve -listen 127.0.0.1:8080 -web-dir web/dist
```

Runs as UID/GID `10001:10001` (`aporia`) with `/workspace` mounted from the per-mission workspace directory. All commands are additionally constrained by `DockerRunner` (`--rm --init --read-only --tmpfs /tmp --pids-limit=128 --memory=256m --cpus=1`) and `scope.Gate`.
