# 查看已完成的评测归档

`aporia serve` 在启动时读取一个 v0.1 合成评测目录。一次套件中的每个场景对应一个 run。启动成功后，所有请求读取同一份内存快照，原归档在磁盘上有变化时，可重新启动服务载入。

## 启动和查询

从 Aporia 根目录运行以下 PowerShell 命令。独立输出目录使本次报告可以准确定位。

```powershell
$out = Join-Path 'benchmarks/out' ([guid]::NewGuid().ToString('N'))
go run ./cmd/aporia benchmark -out $out
if ($LASTEXITCODE) { throw 'Benchmark failed' }
$report = Get-ChildItem -Directory -LiteralPath $out | Select-Object -First 1
go run ./cmd/aporia serve -report $report.FullName -listen 127.0.0.1:8080
```

在第二个终端查询。

```powershell
$api = 'http://127.0.0.1:8080/api/v1'
Invoke-RestMethod "$api/health"
Invoke-RestMethod "$api/runs"
curl.exe -N -H 'Last-Event-ID: 2' "$api/runs/bench-worker-denied-001/events/stream"
```

| GET 路径 | 返回内容 |
|---|---|
| `/api/v1/health` | `mode=replay`、数据来源、已载入的运行数、轨迹校验方式及检查时间 |
| `/api/v1/runs` | 按套件顺序列出 run ID、场景 ID、epoch、评测通过状态、延迟和回放账本 |
| `/api/v1/runs/{run_id}` | 单个场景的运行摘要。协议终态见 `ledger.terminal_counts`，预期的拒绝场景可以同时有 `passed=true` 和 `failed` 终态 |
| `/api/v1/runs/{run_id}/events` | 已落库事件的有序数组。载荷只含 actor、摘要、字节数及可选的用量和终态 |
| `/api/v1/runs/{run_id}/events/stream` | 同一组事件的有限 SSE 回放。每个默认消息的 `id` 是落库序号，最后发送 `event: end` 和 `last_sequence` |
| `/api/v1/artifacts` | 按哈希去重的 Artifact 元数据和引用位置 |
| `/api/v1/artifacts/{hash}` | 大小及关联的 `run_id`、`event_id`、`sequence`。可据此定位引用该文件的归档事件 |

带 `Last-Event-ID` 的请求只回放序号更大的事件。游标已到末尾时返回 HTTP 204，非法游标返回 400。没有落库事件的场景返回空数组，首次 SSE 请求以序号 0 通知结束。重复和冲突尝试计入账本，对应的原事件只发送一次。未知 run 或 Artifact 返回 404，向查询端点 POST 返回 405。

## 归档校验

服务要求 `summary.json` 和同一套件的 12 份 JSONL 均已写完。启动时核对场景身份、run/epoch、序号、回放账本、Artifact 引用大小和汇总计数。新格式还逐文件核对 SHA-256。旧格式的 `trace_integrity` 返回 `legacy`。不一致的归档会在监听端口前报错。读取上限为汇总 1 MiB、每份轨迹 16 MiB。

归档保存了事件及 Artifact 引用。原始文件字节和认知图均未存入此格式。服务从归档投影元数据，桥接进程、SQLite 连接和执行沙箱都处于离线状态。各响应的数据结构见[共享契约](../contracts/schemas/archive-api.schema.json)。

## 构建镜像和本地演练

镜像面向 Linux，只包含静态归档服务二进制和固定场景清单，以 UID/GID 65532 运行。源码构建使用 Go 构建阶段，最终阶段使用 `scratch`。托管时将完整且可读的报告目录以只读卷挂载到 `/report`，容器端口为 8080。

```powershell
docker build -f docker/report/Dockerfile -t aporia-report:local .
```

本地有 Linux Docker 引擎时，以下脚本会生成合成报告、构建镜像、通过 `docker image inspect` 检查最终大小，并在宿主回环端口验证 HTTP 和 SSE。演练结束后删除临时容器，保留镜像。传入 `--report` 可复用已有报告。脚本会为非 root 容器准备只读副本。

```powershell
python docker/report/demo.py
```

也可以使用本机 Go 工具链导出单层 OCI 镜像。导出文件同时包含 Docker 归档索引。当模块缓存已备齐时，这一步可离线执行。导出器同时检查未压缩文件系统层和归档文件均不超过 3,000,000,000 字节。

```powershell
python docker/report/demo.py --export dist/aporia-report-linux-amd64.tar --arch amd64
docker load --input dist/aporia-report-linux-amd64.tar
```
