# Aporia Web Console (`web/`)

Aporia（悖隙）授权安全研究控制面前端，完全独立于 Go 控制面与 `runtime/pi-bridge` 目录开发，零侵入后端代码，打包产物 `web/dist` 可直接由 Go `embed.FS` 内嵌进单一二进制文件。

## Provider 配置隐私

Provider 表单显示凭据配置状态。浏览器保存和导出的公开配置使用固定标记表示是否有 Key。接入地址保留主机及路径，过滤用户信息、查询参数和片段。原始凭据字段、请求头和错误正文会被移除。名称、模型名和 URL 路径按公开信息处理。

控制台在加载旧配置时迁移 Provider 部分，并保留其他配置项。如果浏览器拒绝写入，本次使用脱敏后的内存数据，下次加载时重试磁盘清理。

## 快速启动

```bash
cd web
bun install
bun run dev      # 开发服务器 http://localhost:5173
bun run build    # TypeScript 校验 + 生产构建 -> web/dist
```

## 三种运行模式（遵守“不造假后端能力”原则）

1. **离线 Trace 回放模式（0 后端依赖）**：在“回放与诊断”中直接拖入本地 `trace.jsonl`、`contracts/fixtures/worker-events.jsonl` 或 `aporia inspect` 导出的 JSON 事件数组，实时解析四列 Token 账本、Prefix Cache 命中率与 SHA-256 Artifact 预览。
2. **夹具预览模式（Fixture Preview）**：当 Go HTTP/SSE 控制面尚未启动时，界面顶部明确标注 `FIXTURE PREVIEW`，可用于前端交互联调与视觉评审。
3. **在线控制面模式（Live · Go API）**：启动后自动探测 `GET /api/v1/health`，接入实时 SSE 事件流（`GET /api/v1/runs/:run_id/events/stream`）。

## 后端对接契约（供 Go HTTP 控制面参考）

所有跨语言字段遵循 `AGENTS.md` 约定，使用 `snake_case` 与 `RFC3339Nano`：

- `GET /api/v1/health` → `{ go_control_plane, pi_bridge, sqlite_wal, docker_sandbox }`
- `GET /api/v1/runs/:run_id/events` → `storage.Event[]`
- `GET /api/v1/runs/:run_id/events/stream` → `text/event-stream` (`storage.Event`)
- `GET /api/v1/artifacts/:sha256` → 按字节偏移切片返回 Artifact 内容
