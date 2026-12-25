# Aporia v0.1 合成 Benchmark 方案

## 目标与边界

v0.1 benchmark 只验证确定性控制面、JSON-RPC 生命周期、Artifact 引用、事件持久化和证据门数据结构。所有输入都是仓库内固定的合成 fixture，不访问真实网络、外部目标、云服务或安全工具。Mock Worker 的工具回调只返回预置结果，Host 默认拒绝工具执行。

场景使用各自固定的 run_id 和 epoch 起点。每次评测创建新报告目录，每个场景另建临时 SQLite/Artifact 目录，以便重复运行并核对同一套输入。轨迹记录事件摘要、hash、长度和状态。

## 当前可复用能力

- contracts/schemas/rpc.schema.json 定义 run_worker_loop、complete_structured、tool_call、tool_result、事件、取消和终态。
- contracts/schemas/artifact.schema.json 定义 SHA-256 Artifact 引用和 preview 上限。
- internal/storage 提供 WAL、单写者队列、单事件事务、event_id 幂等和 ArtifactStore。
- internal/host 提供 stdio bridge host 和非执行 tool callback 拒绝。
- runtime/pi-bridge 提供确定性 mock backend、全双工 RPC、deadline、cancel、EOF 与乱序 callback 测试。

## 固定合成场景

每个场景使用 JSON fixture，包含 scenario_id、run_id、request、tool_plan、expected_events、expected_terminal 和 budget。fixture 不包含真实目标地址或可执行命令。

| 场景 | 输入 | 期望行为 | 主要断言 |
|---|---|---|---|
| structured_planner_ok | complete_structured + 小型 JSON Schema | Mock bridge 返回 schema 合法对象 | terminal completed，四列 usage 合法 |
| worker_no_tool | run_worker_loop，tools 为空 | Mock Worker 直接完成 | worker_delta、usage、terminal、response 顺序正确 |
| worker_tool_denied | Worker 发起合成 tool_call | Host 返回 tool_error，不执行工具 | callback 有拒绝结果，工具参数不落明文 |
| worker_tool_artifact | 合成回调和本地样例文件 | Host 拒绝回调，评测单独写入并引用固定样例 | 哈希匹配、超长 preview 被拒、证据转人工复核 |
| deadline_pending_callback | callback 未及时返回 | bridge 取消 pending request | 外层 deadline_exceeded，pending map 清空 |
| operator_cancel | run 中发送 cancel | bridge 和 Host 结束 epoch | terminal cancelled |
| stdin_eof | 已收到等待中的合成回调后关闭输入 | bridge 结束请求并退出 | cancelled、退出码 0、stdout 全部是协议帧 |
| malformed_frame | 非 JSON、错误版本或缺 context | 返回 protocol_error | 不写入状态事件 |
| cross_run_frame | run_id/epoch 与 Host 不同 | Host 拒绝 | 不产生状态迁移 |
| idempotent_replay | 同一 event_id 重放相同事件 | storage 返回同一 sequence | 不重复写入 |
| event_conflict | 同一 event_id 改 payload | storage 返回冲突 | 原事件不变 |
| artifact_orphan_cleanup | 未被事件引用的 Artifact 后重启 | 清理孤儿文件 | 被引用文件保留 |

Trace Replay 是每个场景共用的核验步骤。另有两份固定 JSONL，可用 replay 命令单独检查拒绝、幂等和冲突语义。

## Trace Replay 格式

每行一个共享 Replay Schema 定义的脱敏事件。

    seq, event_id, run_id, epoch, actor, event_type, created_at, payload_sha256, payload_bytes
    artifact_refs, terminal_status, replay_outcome, usage{input_tokens,cached_input_tokens,uncached_input_tokens,output_tokens}

Replay 不执行工具，不访问任何目标。它只校验事件顺序、context 一致性、terminal 状态、Artifact 引用、幂等性和 token 账本。

## Evidence Gate 合成规则

v0.1 只定义数据门，不定义真实漏洞判断。合成 EvidenceFinding 经 proposed、artifact_checked、retest_pending、needs_human 状态流转。涉及状态变更、缺少 cleanup 或 fixture 不完整时停在 needs_human。verified 在 v0.1 不允许自动产生。任何 Mock Worker 自报 verified 都必须降级为 proposed 并记录拒绝原因。

## 指标

每次 benchmark 输出机器可读 summary.json，至少包括 scenario 总数/通过/失败/跳过、protocol error、context mismatch、工具拒绝数、storage event/重复/conflict 数、Artifact 写入/引用/孤儿清理数、terminal 分布、四列 token、P50/P95 latency、verified_count 和 gate_bypass_count。

v0.1 通过条件如下。

- 12 个固定场景可重复运行。
- go test ./...、go vet ./...、共享契约 fixture、Bun bridge 测试和 typecheck 全部通过。
- 所有工具 callback 都回到 Host，Host 默认拒绝执行。
- 原始 prompt、工具参数和外部回显不出现在 EventLog。
- event_id 重放不重复写入，冲突重放不覆盖原事件。
- verified_count == 0 且 gate_bypass_count == 0。

## 实施顺序

1. 固化 benchmarks/v0.1/*.json 和 golden summary.json。
2. 添加 Go benchmark runner，只调用 storage、host 和 mock bridge，不执行外部工具。
3. 添加 Trace Recorder/Replay，复用现有 EventLog，不创建第二套存储接口。
4. 添加合成 Evidence Gate，复用 contracts/schemas，不实现 PoC/retest executor。
5. 串起 Go、契约、Bun 测试和 replay golden diff。

## v0.2 入口

只有 v0.1 合成 benchmark 稳定后，才评估多 Worker lease、真实 sandbox 生命周期和新的对外 Schema。任何新增 Finding、SSE 或 Trace 字段必须先更新 contracts/schemas 与 fixtures，再改 Go/TS 实现。
