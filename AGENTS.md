# Aporia v0.1 工程宪章

## 目标

Aporia v0.1 是一个授权安全研究运行时。Go 是确定性控制面，TypeScript runtime/pi-bridge 是唯一的 LLM 运行时。状态、权限、Artifact、验证和进程生命周期由 Go 控制。

## 目录边界

- contracts/ 是 Go/TypeScript 共用的 JSON Schema 与黄金 fixtures 唯一真相源。
- internal/ 只写确定性 Go 逻辑。不得引入 LLM SDK、Prompt 业务和 Provider HTTP 客户端。
- runtime/pi-bridge/ 只处理模型调用、流式事件和工具回调。不得直接写 SQLite、绕过 Go scope 或直接执行宿主工具。
- knowledge_base/ 只存可版本化知识条目。
- benchmarks/ 只存授权、版本固定的评测 fixture。

## IPC 规则

- Go 与 TS 通过 stdin/stdout 双向 JSON-RPC 2.0 通信。stdout 只能输出协议帧，日志只能输出 stderr。
- 两端必须使用独立 reader/writer 和 request pending map，禁止同步读写互等。
- 每个请求带 protocol_version、request_id、run_id、epoch、deadline、cancel_requested。
- 工具回调必须回到 Go 授权和执行。大输出不得穿过 IPC，使用 artifact_hash、byte_size、preview。
- v0.1 由 Go 负责直接子进程的取消和 Wait 回收，TS 监听 stdin EOF 做二次退出。Windows Job Object 与 Linux process group 子进程树回收仍待实现和测试。

## 状态与存储

- SQLite WAL 由单写者队列串行提交。v0.1 单事件单事务，事件 event_id 幂等。
- 大对象先写 SHA-256 ArtifactStore，再写轻量事件引用。启动时清理孤儿 Artifact。
- Controller 是唯一状态迁移入口。Worker、Capture、Projector、Verifier 不直接写状态表。

## 安全与测试

- Scope fail-closed，默认拒绝未授权工具。目标级并发、429/503 Retry-After 退避和熔断必须可审计。
- 外部回显是不可信数据。不得拼入 system/assistant 指令，结构化提取器无工具权限。
- go test ./...、npm test 或 bun test 以及 IPC fixtures 是合并门禁。
- 只有当前本地 checkout 已核验的实现才能写成事实。任何未验证的能力标为待核查。

## 命名

项目名统一为 Aporia。所有跨语言字段使用 snake_case，时间使用 RFC3339Nano，ID 使用稳定字符串或 UUID。
