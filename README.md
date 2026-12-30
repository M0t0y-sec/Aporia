# Aporia（悖隙）

**简体中文** | [English](README.en.md)

Aporia 是一个面向授权安全研究的多组件运行时与控制面系统。系统采用 **Go 确定性控制面 + TypeScript `pi-bridge` 模型运行时 + React Web 控制台** 的分层架构，所有跨语言通信、事件日志、Artifact 存储、授权范围与验证流程均由版本化 JSON Schema 契约约束。

> **状态与边界说明**：仓库当前处于 V1.0 开发中。请仅在明确授权的目标与实验环境中使用；生产可用性与第三方基准排名仍待独立测量，详见 [V1.0 工程目标](docs/V1.0.md) 与 [优化记录](CHANGELOG.md)。

## 核心架构

```text
React Web Console (web/)
        │  HTTP / SSE (/api/v1/*)
        ▼
Go Control Plane (cmd/aporia, internal/server)
  ├── kernel/       唯一状态迁移入口 (Controller) 与任务生命周期调度 (MissionRunner)
  ├── scope/        fail-closed 授权门禁 (CIDR/Domain/URL/Port/Tool、并发限流、429 退避与熔断)
  ├── executor/     受控工具执行器 (Docker 沙箱 / 显式 lab-local 模式)
  ├── verifier/     确定性验证流水线 (L1 来源 / L2 SHA-256 原始回执 / L3 隔离非破坏复测)
  ├── storage/      SQLite WAL 单写者事件日志 (event_id 幂等) 与 SHA-256 ArtifactStore
  ├── host/         stdio 子进程托管与脱敏记录
  ├── benchmark/    12 个固定合成场景评测、轨迹回放与脱敏回归导出
  └── reportserver/ 已完成归档的只读 HTTP/SSE 回放服务
        │  stdio 全双工 JSON-RPC 2.0 (snake_case, RFC3339Nano)
        ▼
TypeScript Runtime (runtime/pi-bridge/)
  ├── mock-backend.ts      确定性离线 Mock 后端（按字节估算用量）
  └── provider-backend.ts  真实 LLM Provider 后端（流式回调与工具往返）
```

### 设计原则

- **契约唯一真相源**：`contracts/` 存放 Go 与 TypeScript 共用的 JSON Schema 及黄金 fixtures，由 `node contracts/test-contracts.mjs` 统一校验。
- **确定性与模型隔离**：`internal/` 只编写确定性 Go 逻辑，不引入 LLM SDK 或 Prompt 业务；`runtime/pi-bridge/` 不直接写 SQLite、不绕过 Go `scope.Gate`，也不直接执行宿主工具。
- **Fail-Closed 安全边界**：默认拒绝未授权工具与目标。外部回显视为不可信数据；大输出先写入 SHA-256 `ArtifactStore`，IPC 仅传递 `artifact_hash`、`byte_size` 与截断 `preview`。
- **可审计与可复现**：SQLite WAL 串行提交、事件 `event_id` 幂等、逐文件 SHA-256 校验的评测轨迹，以及浏览器端 Provider 凭据脱敏迁移。

## 目录结构

| 目录 | 说明 |
| --- | --- |
| `cmd/aporia/` | 主 CLI（`record`、`put-artifact`、`inspect`、`bridge`、`benchmark`、`replay`、`trace2fixture`、`serve`、`mission`） |
| `cmd/aporia-report/` | 独立只读归档报告服务入口 |
| `contracts/` | 跨语言 JSON Schema、黄金 fixtures 与契约校验脚本 |
| `internal/` | Go 确定性控制面各核心包（`kernel`、`scope`、`executor`、`verifier`、`storage`、`host`、`server`、`reportserver`、`benchmark`、`contracts`） |
| `runtime/pi-bridge/` | TypeScript stdio JSON-RPC 2.0 模型运行时 |
| `web/` | React 19 + Vite + Tailwind CSS v4 + Zustand + TanStack Query 控制台 |
| `docker/sandbox/` | 授权工具执行容器镜像 `aporia-sandbox:v1.0`（非 root，含 `curl`/`python3`/`jq`/`nmap`/`nc`/`dig`/`ffuf`） |
| `docker/report/` | 精简 Linux 只读归档服务镜像与演练脚本 |
| `benchmarks/` | 版本固定的离线评测场景与脱敏回归夹具 |
| `docs/` | 工程目标、归档 API 与评测计划文档 |

## 快速开始

### 环境要求

- Go `1.25+`
- Bun `1.1+`（用于 `runtime/pi-bridge` 与 `web`）
- Node.js（用于运行 `contracts/test-contracts.mjs` 契约校验）
- Docker（可选，用于 `aporia-sandbox:v1.0` 隔离执行工具）

### 1. 构建前端与沙箱镜像（可选）

```powershell
# 构建 Web 控制台静态产物 -> web/dist
cd web
bun install --frozen-lockfile
bun run build
cd ..

# 构建工具执行沙箱镜像（需 Docker）
docker build -t aporia-sandbox:v1.0 -f docker/sandbox/Dockerfile .
```

### 2. 启动实时控制面（HTTP / SSE）

```powershell
$env:APORIA_HOME = ".aporia"
go run ./cmd/aporia serve -listen 127.0.0.1:8080 -web-dir web/dist
```

常用参数：

- `-docker-image`（或环境变量 `APORIA_SANDBOX_IMAGE`）：默认 `aporia-sandbox:v1.0`
- `-docker-network`（或环境变量 `APORIA_DOCKER_NETWORK`）：默认 `bridge`
- `-lab-local`：Docker 不可用时，显式允许仅限实验环境的本地命令执行
- `-allow-mock`：未配置 LLM Provider 时，显式允许离线 Mock 后端
- `-report <dir>`：传入归档目录时自动切换为只读回放模式（`reportserver`），详见 [归档 API](docs/archive-api.md)

### 3. 无头模式运行单次任务

```powershell
go run ./cmd/aporia mission run `
  -name "lab-check" `
  -kind web_blackbox `
  -goal "检查授权目标的基础暴露面" `
  -target "http://127.0.0.1:3000" `
  -budget 5 `
  -deadline 10 `
  -max-steps 16
```

## 离线评测、回放与回归

```powershell
# 运行 12 个固定合成场景，每次生成独立 benchmarks/out/run-* 目录
go run ./cmd/aporia benchmark -out benchmarks/out

# 回放单条脱敏轨迹
go run ./cmd/aporia replay -trace benchmarks/v0.1/fixtures/traces/worker-tool-denied.jsonl

# 校验最新评测报告与全部轨迹的共享契约和 SHA-256
$report = Get-ChildItem benchmarks/out/run-*/summary.json | Sort-Object LastWriteTime -Descending | Select-Object -First 1
node contracts/test-contracts.mjs $report.DirectoryName

# 以只读归档 API 模式启动（健康状态标记为 replay / benchmark_archive）
go run ./cmd/aporia serve -report $report.DirectoryName

# 将断言失败的合成场景导出为脱敏回归用例
go run ./cmd/aporia trace2fixture -report $report.DirectoryName
```

Mock 演练示例：

```powershell
$env:APORIA_HOME = ".aporia-demo"
go run ./cmd/aporia bridge -run run-demo-001 -epoch 1 -request contracts/fixtures/complete-structured.request.json -exe bun -script runtime/pi-bridge/src/main.ts
go run ./cmd/aporia inspect -run run-demo-001
```

## Web 控制台运行模式

`web/` 控制台遵循“不伪造后端能力”原则，明确区分三种数据来源：

1. **实时控制面（Live）**：连接 `aporia serve` 提供的 `/api/v1/*` 与 SSE 事件流。
2. **只读归档回放（Replay / Offline Trace）**：连接 `aporia serve -report <dir>`，或直接在界面导入本地 `summary.json`、`trace.jsonl` 及 `aporia inspect` 导出的事件数组。
3. **夹具预览（Fixture Preview）**：未启动后端时使用本地固定样例，顶部显式标注 `FIXTURE PREVIEW`。

浏览器端保存和导出的 Provider 配置仅保留公开状态与脱敏地址（过滤用户信息、查询参数和片段），详见 [web/README.md](web/README.md)。

## 运行检查与测试

```powershell
# Go 控制面
go test -mod=readonly ./...
go vet ./...

# 跨语言契约
node contracts/test-contracts.mjs

# TypeScript pi-bridge
cd runtime/pi-bridge
bun install --frozen-lockfile
bun run typecheck
bun test
bun build src/main.ts --target=bun --outdir=dist

# React Web 控制台
cd ../../web
bun install --frozen-lockfile
bun run typecheck
bun test
bun run build
```

## 相关文档

- [工程宪章 (AGENTS.md)](AGENTS.md)
- [V1.0 工程目标与验收项](docs/V1.0.md)
- [归档 API 说明](docs/archive-api.md)
- [优化记录 (CHANGELOG.md)](CHANGELOG.md)
- [pi-bridge 协议说明](runtime/pi-bridge/README.md)
- [Web 控制台说明](web/README.md)
- [沙箱镜像说明](docker/sandbox/README.md)

## 安全与合规声明

Aporia 仅用于经过明确书面授权的安全研究、渗透测试验证、CTF 与本地合成评测。严禁用于未授权目标。
