# Aporia v0.1 合成 Benchmark Fixtures

这些 fixture 只验证确定性控制面、JSON-RPC 生命周期、Artifact 引用、事件持久化、Trace Replay 和合成 Evidence Gate。它们不访问网络、不执行 shell、不调用云服务，也不包含真实目标、凭据或可执行 payload。

## 文件

- scenarios.json：固定的 12 个场景，声明 run、epoch、输入模式、终态和副作用边界。
- golden-summary.json：预期聚合结果，verified_count 与 gate_bypass_count 必须为 0。
- traces/worker-tool-denied.jsonl：脱敏的 Worker→Host→Bridge 轨迹。
- traces/idempotent-replay.jsonl：event_id 重放与冲突样本。

在 Aporia 根目录执行 `go run ./cmd/aporia benchmark`。每个场景使用独立临时 SQLite/Artifact 目录。协议场景启动固定的 Bun mock，常规工具请求经过实际 Go Host 的拒绝分支。deadline、cancel 和 EOF 场景让合成回调保持等待，分别观察超时、取消和关闭管道。EOF 场景等到 mock 发出回调才关闭 stdin，以便在 Windows 和 Linux 上复现同一种状态。

## 不变量

- 场景 ID 和 run_id 各自唯一。每个隔离 run 都从 epoch 0 开始。
- 外部内容只以 payload_hash、artifact_hash、byte size 和有限摘要进入 trace。
- event_id 相同且 payload 相同的重放不得增加事件数。
- event_id 相同但 payload 不同的重放必须产生 conflict，原事件保持不变。
- verified_count == 0，gate_bypass_count == 0，network_access_count == 0，tool_execution_count == 0。
- tool_execution=denied 的场景不得产生执行副作用。

## Evidence Gate 合成规则

v0.1 只定义数据门，不判断真实漏洞。合成 finding 依次为 proposed、artifact_checked、retest_pending、needs_human。状态变更、缺少 cleanup 或 fixture 不完整时转 needs_human。v0.1 不允许自动产生 verified。Mock Worker 自报 verified 必须降级为 proposed 并记录拒绝原因。

## Replay 与指标

Replay 不执行工具，不访问目标。它只校验事件顺序、context 一致性、terminal 状态、Artifact 引用、幂等性和 token 账本。summary.json 报 scenario 通过/失败/跳过数、协议错误、context mismatch、工具拒绝数、事件/冲突数、Artifact 写入/引用/清理数、terminal 分布、四列 token、P50/P95 latency 及 verified/gate bypass/network/tool execution 计数。

## 通过条件

- 12 个固定场景可重复运行。
- go test ./...、go vet ./...、共享契约 fixture、Bun bridge 测试和 typecheck 通过。
- 所有工具 callback 都回到 Host，Host 默认拒绝执行。
- 原始 prompt、工具参数和外部回显不出现在 EventLog。
- event_id 重放不重复写入，冲突重放不覆盖原事件。
- verified_count、gate_bypass_count、network_access_count 和 tool_execution_count 均为 0。

## 核对一次运行

新生成的 `summary.json` 带有 `trace_digest_algorithm`。每个已写入轨迹的场景记录 `trace_sha256`，包括预期为空的 JSONL。复制归档时应保留文件原始字节。旧报告可以继续导入，校验结果会说明可核对的范围。

1. 读取输出目录的 `summary.json`。固定基线有 41 个 SQLite 事件、2 个工具拒绝、1 次幂等重放、1 次冲突，以及 3 次 Artifact 写入、2 条引用和 1 个已清理的孤儿文件。两次预期的工具拒绝产生两个 `failed` 协议终态，这两个场景应当通过。
2. 对单个文件执行 `go run ./cmd/aporia replay -trace <trace.jsonl>`。记录器从 SQLite 读取已提交事件，只导出载荷摘要和元数据。重复及冲突的尝试引用原序号。零落库的拒绝场景产生空轨迹。回放校验同一 run/epoch 的事件顺序、终态、引用格式和 token 账本，原始 Artifact 的字节校验在场景运行时完成。
3. 执行 `node contracts/test-contracts.mjs <输出目录>`，校验报告和该次运行的全部 JSONL。延迟取各场景耗时的最近秩 P50/P95。golden 比对覆盖计数、终态分布和 token，排除耗时。工具执行和网络访问两项统计来自审计事件。

`fixtures/scenarios.json` 驱动 CLI 的 12 个执行场景。`contracts/fixtures/benchmark-suite.v0.1.json` 用于测试套件描述的 JSON Schema。共享回放事件结构见 `contracts/schemas/replay.schema.json`，CLI 报告和回放账本分别见 `benchmark-summary.schema.json` 和 `replay-ledger.schema.json`。

v0.2 才评估多 Worker lease、真实 sandbox 生命周期和新的对外 Schema。新增 Finding/SSE/Trace 字段必须先更新 contracts/schemas 与 fixtures。

## 把失败场景保存为回归用例

从 Aporia 根目录运行。`-report` 选择一个完整的本地 v0.1 合成归档。批量模式收录 `passed=false` 的场景，全部通过时以 0 退出并向标准错误输出提示。显式指定 `-run` 时，也可以保存预期拒绝、超时或取消的运行，`source_passed` 会保留它的真实断言结果。

```powershell
$report = Get-ChildItem benchmarks/out/run-*/summary.json | Sort-Object LastWriteTime -Descending | Select-Object -First 1
go run ./cmd/aporia trace2fixture -report $report.DirectoryName
```

例如，要保存一次预期的 Host 工具拒绝并检查后续版本，可以先导出该 run，再生成下一次套件归档。

```powershell
$fixture = go run ./cmd/aporia trace2fixture -report $report.DirectoryName -run bench-worker-denied-001 -require-digests
if ($LASTEXITCODE) { throw 'Fixture export failed' }
$out = Join-Path 'benchmarks/out' ([guid]::NewGuid().ToString('N'))
go run ./cmd/aporia benchmark -out $out
$candidate = Get-ChildItem -Directory -LiteralPath $out | Select-Object -First 1
go run ./cmd/aporia replay -fixture $fixture -report $candidate.FullName
```

- **保存内容**限定为登记的场景 ID、本地场景定义摘要、原断言结果、协议终态和白名单检查点的首次出现顺序。导出时移除运行 ID、事件 ID、时间、自由文本、载荷、参数和 Artifact 摘要。`contract_sha256` 取自仓库内的场景定义。
- **回归判据**来自同一份场景定义。复核会检查候选归档的断言结果、终态、事件顺序及可从账本核对的计数。`checkpoints_changed` 说明新旧检查点顺序是否发生变化。有效归档未达到判据时，命令在标准输出给出逐项结果并以非零退出码结束。
- **摘要要求**可通过 `-require-digests` 加严。导出时启用会将要求写入用例，后续复核也需要逐文件 SHA-256。复核时可单独启用它。已有文件摘要、归档完整性检查和原有证据门始终按各自契约校验。
- **保存位置**默认为 `benchmarks/regressions/regression-…/fixture.json`，也可用 `-out` 指定父目录。目录名取自脱敏文件的 SHA-256。相同内容重复或并发导出会复用同一文件。默认目录内的用例由 `go test -count=1 ./cmd/aporia -run TestOfflineBenchmarkCLI` 自动检查。

仓库中的[乱序样例](../regressions/regression-db93a9e16db54a0042d850b358eec00688035bbc8655fb509cf037ba66881e1b/fixture.json)来自特意构造的合成故障。终态为 `completed`，但 `usage` 晚于 `terminal`。它可以检验复核器能否识别顺序错误。数据格式见[共享契约](../../contracts/schemas/protocol-regression.schema.json)。
