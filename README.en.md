# Aporia

[简体中文](README.md) | **English**

Aporia is a multi-component runtime and control plane for authorized security research. It separates concerns across a **deterministic Go control plane**, a **TypeScript `pi-bridge` model runtime**, and a **React web console**, governed by versioned JSON Schema contracts.

> **Status & Boundaries**: This repository is under active V1.0 development. Use only against explicitly authorized targets and lab environments. Production readiness and independent benchmark rankings remain unverified; see [V1.0 Engineering Goals](docs/V1.0.md) and [CHANGELOG](CHANGELOG.md).

## Architecture

```text
React Web Console (web/)
        │  HTTP / SSE (/api/v1/*)
        ▼
Go Control Plane (cmd/aporia, internal/server)
  ├── kernel/       Single state-transition entry point (Controller) & mission lifecycle runner (MissionRunner)
  ├── scope/        Fail-closed authorization gate (CIDR/domain/URL/port/tool rules, concurrency limits, 429 backoff & circuit breaker)
  ├── executor/     Controlled tool executor (Docker sandbox / explicit lab-local mode)
  ├── verifier/     Deterministic verification pipeline (L1 provenance / L2 verbatim SHA-256 receipt / L3 isolated non-destructive PoC retest)
  ├── storage/      Single-writer SQLite WAL event log (idempotent event_id) & SHA-256 ArtifactStore
  ├── host/         stdio subprocess supervisor & redacted event persistence
  ├── benchmark/    12 fixed synthetic benchmark scenarios, trace replay & redacted regression export
  └── reportserver/ Read-only HTTP/SSE archive server for completed benchmark reports
        │  Full-duplex stdio JSON-RPC 2.0 (snake_case, RFC3339Nano)
        ▼
TypeScript Runtime (runtime/pi-bridge/)
  ├── mock-backend.ts      Deterministic offline mock backend (byte-estimated usage)
  └── provider-backend.ts  LLM provider backend (streaming deltas & tool callbacks)
```

### Design Principles

- **Contracts as Single Source of Truth**: `contracts/` defines the shared JSON Schemas and golden fixtures validated across Go and TypeScript via `node contracts/test-contracts.mjs`.
- **Deterministic Core Isolation**: `internal/` contains only deterministic Go logic—no LLM SDKs or prompt business logic. `runtime/pi-bridge/` never writes SQLite directly, never bypasses Go `scope.Gate`, and never executes host tools.
- **Fail-Closed Safety**: Unauthorized tools and targets are denied by default. External responses are treated as untrusted data. Large outputs are stored in the SHA-256 `ArtifactStore`, passing only `artifact_hash`, `byte_size`, and a bounded `preview` over IPC.
- **Auditability & Reproducibility**: Serialized SQLite WAL commits, idempotent `event_id` handling, per-file SHA-256 verified benchmark traces, and redacted browser-side provider configuration storage.

## Repository Layout

| Directory | Description |
| --- | --- |
| `cmd/aporia/` | Primary CLI (`record`, `put-artifact`, `inspect`, `bridge`, `benchmark`, `replay`, `trace2fixture`, `serve`, `mission`) |
| `cmd/aporia-report/` | Standalone read-only archive report server entrypoint |
| `contracts/` | Cross-language JSON Schemas, golden fixtures, and contract validator |
| `internal/` | Go control-plane packages (`kernel`, `scope`, `executor`, `verifier`, `storage`, `host`, `server`, `reportserver`, `benchmark`, `contracts`) |
| `runtime/pi-bridge/` | TypeScript stdio JSON-RPC 2.0 model runtime |
| `web/` | React 19 + Vite + Tailwind CSS v4 + Zustand + TanStack Query console |
| `docker/sandbox/` | Non-root sandbox image `aporia-sandbox:v1.0` (`curl`, `python3`, `jq`, `nmap`, `nc`, `dig`, `ffuf`) |
| `docker/report/` | Minimal Linux read-only archive server image and demo scripts |
| `benchmarks/` | Version-pinned offline synthetic benchmark fixtures and regressions |
| `docs/` | Engineering goals, archive API spec, and benchmark plan |

## Quick Start

### Prerequisites

- Go `1.25+`
- Bun `1.1+` (for `runtime/pi-bridge` and `web`)
- Node.js (to run `contracts/test-contracts.mjs`)
- Docker (optional, for isolated execution with `aporia-sandbox:v1.0`)

### 1. Build Web Console & Sandbox Image (Optional)

```powershell
# Build static SPA assets -> web/dist
cd web
bun install --frozen-lockfile
bun run build
cd ..

# Build the non-root sandbox image (requires Docker)
docker build -t aporia-sandbox:v1.0 -f docker/sandbox/Dockerfile .
```

### 2. Start the Live Control Plane (HTTP / SSE)

```powershell
$env:APORIA_HOME = ".aporia"
go run ./cmd/aporia serve -listen 127.0.0.1:8080 -web-dir web/dist
```

Common flags:

- `-docker-image` (or `APORIA_SANDBOX_IMAGE`): defaults to `aporia-sandbox:v1.0`
- `-docker-network` (or `APORIA_DOCKER_NETWORK`): defaults to `bridge`
- `-lab-local`: explicitly allow lab-only local command execution when Docker is unavailable
- `-allow-mock`: explicitly allow the offline mock backend when no LLM provider is configured
- `-report <dir>`: switch to read-only archive replay mode (`reportserver`); see [Archive API](docs/archive-api.md)

### 3. Run a Mission Headlessly

```powershell
go run ./cmd/aporia mission run `
  -name "lab-check" `
  -kind web_blackbox `
  -goal "Assess baseline exposure of the authorized target" `
  -target "http://127.0.0.1:3000" `
  -budget 5 `
  -deadline 10 `
  -max-steps 16
```

## Offline Benchmarks, Replay & Regressions

```powershell
# Run the 12 fixed synthetic scenarios into a fresh benchmarks/out/run-* directory
go run ./cmd/aporia benchmark -out benchmarks/out

# Replay a redacted trace
go run ./cmd/aporia replay -trace benchmarks/v0.1/fixtures/traces/worker-tool-denied.jsonl

# Validate the latest report and all trace SHA-256 checksums against shared contracts
$report = Get-ChildItem benchmarks/out/run-*/summary.json | Sort-Object LastWriteTime -Descending | Select-Object -First 1
node contracts/test-contracts.mjs $report.DirectoryName

# Serve the completed archive as a read-only HTTP/SSE API (marked as replay / benchmark_archive)
go run ./cmd/aporia serve -report $report.DirectoryName

# Export failing synthetic scenarios as redacted regression fixtures
go run ./cmd/aporia trace2fixture -report $report.DirectoryName
```

Local mock bridge walkthrough:

```powershell
$env:APORIA_HOME = ".aporia-demo"
go run ./cmd/aporia bridge -run run-demo-001 -epoch 1 -request contracts/fixtures/complete-structured.request.json -exe bun -script runtime/pi-bridge/src/main.ts
go run ./cmd/aporia inspect -run run-demo-001
```

## Web Console Operating Modes

The console in `web/` avoids faking backend capabilities and explicitly surfaces its data source:

1. **Live Control Plane**: connects to `aporia serve` via `/api/v1/*` and live SSE event streams.
2. **Read-Only Replay / Offline Trace**: connects to `aporia serve -report <dir>` or imports local `summary.json`, `trace.jsonl`, or `aporia inspect` JSON arrays directly in the browser.
3. **Fixture Preview**: uses bundled static fixtures when no backend is running, explicitly labeled `FIXTURE PREVIEW`.

Provider configuration saved or exported in the browser stores only public metadata and sanitized base URLs (stripping userinfo, query parameters, and fragments). See [web/README.md](web/README.md).

## Running Checks & Tests

```powershell
# Go control plane
go test -mod=readonly ./...
go vet ./...

# Shared contracts
node contracts/test-contracts.mjs

# TypeScript pi-bridge
cd runtime/pi-bridge
bun install --frozen-lockfile
bun run typecheck
bun test
bun build src/main.ts --target=bun --outdir=dist

# React web console
cd ../../web
bun install --frozen-lockfile
bun run typecheck
bun test
bun run build
```

## Documentation

- [Engineering Charter (AGENTS.md)](AGENTS.md)
- [V1.0 Engineering Goals](docs/V1.0.md)
- [Archive API](docs/archive-api.md)
- [Changelog](CHANGELOG.md)
- [pi-bridge Protocol Guide](runtime/pi-bridge/README.md)
- [Web Console Guide](web/README.md)
- [Sandbox Image Guide](docker/sandbox/README.md)

## Security & Authorization Notice

Aporia is intended strictly for explicitly authorized security research, verification testing, CTFs, and local synthetic benchmarking. Do not use it against unauthorized targets.
