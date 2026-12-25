# Aporia

Aporia v0.1 包含 Go 控制面、TypeScript mock bridge 和可从 CLI 运行的离线合成评测。评测使用同一套 JSON-RPC、SQLite WAL EventLog 和 SHA-256 ArtifactStore。

下一版的发布条件和恢复命令见 [V1.0 工程目标](docs/V1.0.md)。已落地的改动按提交记录在[优化记录](CHANGELOG.md)。

## 运行离线评测

在本目录运行以下命令。需要 Go、Bun 和已安装的 Go 模块。

```powershell
go run ./cmd/aporia benchmark -out benchmarks/out
go run ./cmd/aporia replay -trace benchmarks/v0.1/fixtures/traces/worker-tool-denied.jsonl
```

每次评测生成独立的 `run-*` 目录。标准错误输出给出 `summary.json` 路径，同目录的 `traces/` 含每个场景的 JSONL。场景断言或 golden 比对失败时，CLI 返回非零退出码。传入此次生成的目录可校验报告和全部轨迹的共享契约。

```powershell
$report = Get-ChildItem benchmarks/out/run-*/summary.json | Sort-Object LastWriteTime -Descending | Select-Object -First 1
node contracts/test-contracts.mjs $report.DirectoryName
```

在同一 PowerShell 会话运行 `go run ./cmd/aporia serve -report $report.DirectoryName`，即可在 `127.0.0.1:8080` 查询本次归档。端点、断线续读和本地容器演练见[归档 API](docs/archive-api.md)。

运行 `go run ./cmd/aporia trace2fixture -report $report.DirectoryName` 可将断言失败的合成场景保存到 `benchmarks/regressions/`。命令输出用例路径，`go test -count=1 ./cmd/aporia` 会用新生成的归档复核这些用例。[导出与复核方法](benchmarks/v0.1/README.md#把失败场景保存为回归用例)

## 当前能力

- contracts/schemas/ 定义版本化 RPC 与 Artifact schema，fixtures 由 Node 脚本校验。
- internal/storage/ 提供 WAL SQLite、有界单写者队列、event_id 幂等和 ArtifactStore。
- internal/kernel/ 提供唯一事件提交入口 Controller。
- internal/host/ 托管 stdio bridge，持久化通知/响应。工具 callback 在 host 被明确拒绝，不执行 shell 或 HTTP。
- runtime/pi-bridge/ 提供全双工 JSON-RPC 和确定性 mock backend，输出仅写 stdout 协议，诊断走 stderr。
- internal/benchmark/ 运行 12 个固定场景、记录和回放脱敏轨迹，并校验本地合成证据的人工复核状态。

`web/` 包含 React 控制台，可查看固定样例并导入本地报告。Go CLI 的 `serve` 命令提供归档 HTTP/SSE 回放，健康响应标记数据来源为 `benchmark_archive`。Mock usage 是按字节估算的用量。

## 运行检查

```powershell
cd Aporia
go test -mod=readonly ./...
go vet ./...
node contracts/test-contracts.mjs
cd runtime/pi-bridge
bun install --frozen-lockfile
bun run typecheck
bun test
bun build src/main.ts --target=bun --outdir=dist
cd ../../web
bun install --frozen-lockfile
bun test
bun run build
```

## 本地 mock 演练

在 Aporia 根目录运行。命令中的 run ID 和 epoch 对应请求文件的 context。

```powershell
$env:APORIA_HOME = '.aporia-demo'
go run ./cmd/aporia bridge -run run-demo-001 -epoch 1 -request contracts/fixtures/complete-structured.request.json -exe bun -script runtime/pi-bridge/src/main.ts
go run ./cmd/aporia inspect -run run-demo-001
```

run-worker-loop fixture 会触发 mock tool callback，但 host 返回拒绝结果并持久化交互事件；这只是协议往返测试，不会访问目标、执行命令或验证安全结论。
