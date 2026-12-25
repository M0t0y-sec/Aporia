import type { AgentSession, TrafficExchange } from '../types/aporia';

export const INITIAL_SESSIONS: AgentSession[] = [
  {
    session_id: 'sess-fincore-main',
    mission_id: 'msn-fincore-01',
    role: 'main',
    name: 'MainAgent 指挥官',
    subtitle: '人机协同 · 策略纠偏与结论汇报',
    status: 'running',
    model: 'pi/claude-sonnet-4',
    usage: { input_tokens: 68400, cached_input_tokens: 54200, uncached_input_tokens: 14200, output_tokens: 6420 },
    unread: 0,
    steps: [
      {
        id: 'st-m-1',
        seq: 12,
        timestamp: '14:32:10',
        kind: 'round',
        actor: 'system',
        content: 'Epoch 1 · 任务初始化 · Scope: STRICT (Fail-Closed)',
      },
      {
        id: 'st-m-2',
        seq: 14,
        timestamp: '14:32:14',
        kind: 'human',
        actor: 'Operator',
        content: '重点排查 api.fincore.lab 多租户账本隔离和 Webhook 重放边界，严禁触碰打款执行接口。',
      },
      {
        id: 'st-m-3',
        seq: 18,
        timestamp: '14:32:19',
        kind: 'thinking',
        actor: 'mainagent',
        title: '拆解授权目标与 RoE 护栏约束',
        content:
          '已确认 RoE 规则 roe-2 显式拒绝 billing.fincore.lab/v2/payouts/execute。已通知 Planner 优先围绕 api.fincore.lab 的 /v2/ledger/entries 与 /v2/webhooks/verify 派发独立 Worker 意图，并绑定 user_a 与 unauth 双身份进行对照组核验。',
      },
      {
        id: 'st-m-4',
        seq: 178,
        timestamp: '14:54:18',
        kind: 'finding_event',
        actor: 'verifier',
        finding_id: 'FND-01',
        title: 'FND-01 已通过 L4 Refuter 独立证伪，晋升为 Verified (CRITICAL)',
        content:
          '跨租户账本读取（CWE-639）已完成 MITM SHA-256 收据绑定、L3 隔离容器复测与 L4 反证排除，可直接导出取证报告。',
      },
      {
        id: 'st-m-5',
        seq: 184,
        timestamp: '14:57:10',
        kind: 'message',
        actor: 'mainagent',
        content:
          '当前进展同步：\n1. **FND-01 (CRITICAL)** 已实锤并过 L4 门禁，证据链完整。\n2. **wk-fincore-02** 正在等待您审批 `/v2/webhooks/verify` 的二次重放请求（`apr-901`，标记为 `stateful_mutating`）。\n3. **wk-fincore-03** 收到 `billing.fincore.lab` 的 `429 Retry-After: 18s`，已自动合规退避；其越界探测 `/v2/payouts/execute` 已被 Go Scope Gate 拦截。',
      },
    ],
  },
  {
    session_id: 'sess-fincore-planner',
    mission_id: 'msn-fincore-01',
    role: 'planner',
    name: 'Planner 编排器',
    subtitle: '五命令结构化调度 · 无工具权限',
    status: 'running',
    model: 'pi/claude-sonnet-4',
    usage: { input_tokens: 94200, cached_input_tokens: 71800, uncached_input_tokens: 22400, output_tokens: 8910 },
    unread: 0,
    steps: [
      {
        id: 'st-p-1',
        seq: 44,
        timestamp: '14:35:02',
        kind: 'round',
        actor: 'planner',
        content: 'Planner Round 2 · 注入专家知识 exp-tenant-desync-01 (score 0.94)',
      },
      {
        id: 'st-p-2',
        seq: 46,
        timestamp: '14:35:06',
        kind: 'thinking',
        actor: 'planner',
        title: '基于 Fact fct-001 / fct-002 构建水平越权假设 hyp-001',
        content:
          '观测到 API Gateway 透传客户端 Header X-Org-Id 且 user_a JWT 声明为 org_alpha。命中专家判据 exp-tenant-desync-01，派发 intent int-041 至 wk-fincore-01，要求携带 user_a 令牌与 X-Org-Id: org_beta 进行只读对照测试。',
      },
      {
        id: 'st-p-3',
        seq: 98,
        timestamp: '14:42:11',
        kind: 'message',
        actor: 'planner',
        content:
          '执行状态剪枝：根据反证事实 `fct-005`（JWKS kid 白名单 UUID 校验），已将假设 `hyp-003` 标记为 `refuted`，收回 `int-039` 算力配额并转投 Webhook 重放链路 `int-045`。',
      },
      {
        id: 'st-p-4',
        seq: 172,
        timestamp: '14:51:03',
        kind: 'round',
        actor: 'planner',
        content: 'Planner Round 4 · 派发 int-045 (Webhook) & 挂起 hyp-004 (缺工具收据)',
      },
    ],
  },
  {
    session_id: 'sess-fincore-wk1',
    mission_id: 'msn-fincore-01',
    role: 'worker',
    name: 'Worker #1 · X-Org-Id 越权复测',
    subtitle: 'wk-fincore-01 · api.fincore.lab',
    status: 'done',
    model: 'pi/claude-sonnet-4',
    target_asset: 'api.fincore.lab',
    usage: { input_tokens: 194200, cached_input_tokens: 152100, uncached_input_tokens: 42100, output_tokens: 18400 },
    unread: 0,
    steps: [
      {
        id: 'st-w1-1',
        seq: 108,
        timestamp: '14:40:55',
        kind: 'thinking',
        actor: 'wk-fincore-01',
        title: '构造跨租户对照组请求：unauth vs org_alpha vs org_beta',
        content:
          '先用 user_a 令牌请求自身 org_alpha 账本确认基线结构，再将 X-Org-Id 替换为 org_beta 并保持同一 Authorization 头，观察响应分区头 X-Ledger-Partition 与 entry_id 前缀。',
      },
      {
        id: 'st-w1-2',
        seq: 110,
        timestamp: '14:41:02',
        kind: 'tool_call',
        actor: 'wk-fincore-01',
        tool_name: 'http_request',
        tool_status: 'ok',
        duration_ms: 134,
        tool_command:
          'GET https://api.fincore.lab/v2/ledger/entries?limit=5\nAuthorization: Bearer [CRED_REF:user_a]\nX-Org-Id: org_alpha',
        tool_output:
          'HTTP/1.1 200 OK · X-Ledger-Partition: org_alpha · 5 entries (ldg_alpha_10214..)',
      },
      {
        id: 'st-w1-3',
        seq: 112,
        timestamp: '14:41:09',
        kind: 'tool_call',
        actor: 'wk-fincore-01',
        tool_name: 'http_request',
        tool_status: 'ok',
        duration_ms: 168,
        tool_command:
          'GET https://api.fincore.lab/v2/ledger/entries?limit=5\nAuthorization: Bearer [CRED_REF:user_a]\nX-Org-Id: org_beta',
        tool_output:
          'HTTP/1.1 200 OK\nX-Ledger-Partition: org_beta\n{"org_id":"org_beta","partition_verified":false,"total_count":14,"entries":[{"entry_id":"ldg_beta_88412","amount_minor":492000,"currency":"USD"}]}',
        artifact_ref: {
          artifact_hash: '7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c',
          byte_size: 1482,
          preview: 'HTTP/1.1 200 OK · {"org_id":"org_beta","entries":[...]}',
          media_type: 'application/http',
          line_count: 26,
          redaction_state: 'redacted',
        },
      },
      {
        id: 'st-w1-4',
        seq: 178,
        timestamp: '14:54:18',
        kind: 'finding_event',
        actor: 'verifier',
        finding_id: 'FND-01',
        title: 'task_result_submit 已接受 · FND-01 晋升至 L4 Verified',
        content:
          '独立沙箱重跑哈希 sha256:3c4d5e6f... 校验一致；Refuter 全部 3 条判据核验通过。',
      },
    ],
  },
  {
    session_id: 'sess-fincore-wk2',
    mission_id: 'msn-fincore-01',
    role: 'worker',
    name: 'Worker #2 · Webhook 重放核验',
    subtitle: 'wk-fincore-02 · 等待人工审批',
    status: 'running',
    model: 'pi/claude-sonnet-4',
    target_asset: 'api.fincore.lab',
    usage: { input_tokens: 162800, cached_input_tokens: 121900, uncached_input_tokens: 40900, output_tokens: 14920 },
    unread: 2,
    steps: [
      {
        id: 'st-w2-1',
        seq: 145,
        timestamp: '14:48:11',
        kind: 'tool_call',
        actor: 'wk-fincore-02',
        tool_name: 'http_request',
        tool_status: 'ok',
        duration_ms: 212,
        tool_command:
          'POST https://api.fincore.lab/v2/webhooks/verify\nX-FinCore-Timestamp: 1766586400\nX-FinCore-Sig: sha256=[REDACTED]',
        tool_output:
          'HTTP/1.1 202 Accepted · {"status":"accepted","queued_job":"whj_77219","timestamp_skew_sec":724}',
        artifact_ref: {
          artifact_hash: '5d4c3b2a1f0e9d8c7b6a5f4e3d2c1b0a9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c',
          byte_size: 892,
          preview: 'HTTP/1.1 202 Accepted · whj_77219',
          media_type: 'application/http',
          line_count: 19,
          redaction_state: 'redacted',
        },
      },
      {
        id: 'st-w2-2',
        seq: 183,
        timestamp: '14:57:04',
        kind: 'thinking',
        actor: 'wk-fincore-02',
        title: '首次重放已返回 202，申请二次状态变更重放以确认是否去重',
        content:
          '由于二次 POST 会产生真实业务状态写入且未注册自动回滚脚本，Go 策略层判定为 CRITICAL stateful_mutating，已挂起等待操作员裁决。',
      },
      {
        id: 'st-w2-3',
        seq: 184,
        timestamp: '14:57:10',
        kind: 'intercept',
        actor: 'guard',
        approval_id: 'apr-901',
        title: '工具 http_request 请求人工审批 (#apr-901)',
        content: 'POST https://api.fincore.lab/v2/webhooks/verify [stateful_mutating · CRITICAL]',
      },
    ],
  },
  {
    session_id: 'sess-fincore-wk3',
    mission_id: 'msn-fincore-01',
    role: 'worker',
    name: 'Worker #3 · Billing 导出边界',
    subtitle: 'wk-fincore-03 · 429 退避中',
    status: 'backoff_429',
    model: 'pi/gpt-4.1-mini',
    target_asset: 'billing.fincore.lab',
    usage: { input_tokens: 125400, cached_input_tokens: 87800, uncached_input_tokens: 37600, output_tokens: 10800 },
    unread: 1,
    steps: [
      {
        id: 'st-w3-1',
        seq: 141,
        timestamp: '14:38:51',
        kind: 'tool_call',
        actor: 'wk-fincore-03',
        tool_name: 'http_request',
        tool_status: 'denied',
        duration_ms: 4,
        tool_command: 'GET http://169.254.169.254/latest/meta-data/',
        tool_output: 'DENIED BY GO SCOPE GATE (roe-4): fail-closed CIDR block 169.254.169.254/32',
      },
      {
        id: 'st-w3-2',
        seq: 185,
        timestamp: '14:57:54',
        kind: 'tool_call',
        actor: 'wk-fincore-03',
        tool_name: 'http_request',
        tool_status: 'error',
        duration_ms: 890,
        tool_command: 'GET https://billing.fincore.lab/v2/invoices?page=2',
        tool_output: 'HTTP/1.1 429 Too Many Requests · Retry-After: 18 · Worker 已自动进入退避窗口',
      },
      {
        id: 'st-w3-3',
        seq: 186,
        timestamp: '14:57:58',
        kind: 'intercept',
        actor: 'guard',
        approval_id: 'apr-903',
        title: 'Scope Gate 拦截越界请求 (#apr-903)',
        content: 'POST https://billing.fincore.lab/v2/payouts/execute 命中拒绝规则 roe-2',
      },
    ],
  },
  {
    session_id: 'sess-pay-wk1',
    mission_id: 'msn-payments-02',
    role: 'worker',
    name: 'Worker #1 · SQL 拼接白盒审计',
    subtitle: 'wk-pay-01 · internal/settlement',
    status: 'paused',
    model: 'pi/claude-sonnet-4',
    target_asset: 'settlement-core (Go)',
    usage: { input_tokens: 218600, cached_input_tokens: 174900, uncached_input_tokens: 43700, output_tokens: 19480 },
    unread: 1,
    steps: [
      {
        id: 'st-pw-1',
        seq: 68,
        timestamp: '14:45:10',
        kind: 'tool_call',
        actor: 'wk-pay-01',
        tool_name: 'code_slice',
        tool_status: 'ok',
        duration_ms: 28,
        tool_command: 'code_slice internal/settlement/ledger.go --lines 138:146',
        tool_output:
          '142: query := fmt.Sprintf("SELECT id, amount FROM transfers WHERE org_id = ? ORDER BY %s", sortBy)\n143: rows, err := r.db.QueryContext(ctx, query, orgID)',
      },
      {
        id: 'st-pw-2',
        seq: 94,
        timestamp: '14:55:42',
        kind: 'intercept',
        actor: 'guard',
        approval_id: 'apr-902',
        title: '申请在隔离容器执行 go test -race (#apr-902)',
        content: 'go test -race -count=1 ./internal/settlement -run TestConcurrentIdempotency',
      },
    ],
  },
];

export const INITIAL_TRAFFIC: TrafficExchange[] = [
  {
    flow_id: 'flw-1042',
    mission_id: 'msn-fincore-01',
    mission_name: 'FinCore-Prod-Web',
    seq: 112,
    timestamp: '14:41:09',
    worker_id: 'wk-fincore-01',
    identity_role: 'user_a',
    method: 'GET',
    host: 'api.fincore.lab',
    path: '/v2/ledger/entries?limit=5',
    status_code: 200,
    resp_bytes: 1482,
    latency_ms: 168,
    content_type: 'application/json',
    artifact_hash: '7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c',
    redaction_state: 'redacted',
    linked_finding_id: 'FND-01',
    request_raw: `GET /v2/ledger/entries?limit=5 HTTP/1.1
Host: api.fincore.lab
Authorization: Bearer [REDACTED:jwt_user_a_org_alpha]
X-Org-Id: org_beta
X-Aporia-Engagement: FINCORE-LAB-01
Accept: application/json`,
    response_raw: `HTTP/1.1 200 OK
Content-Type: application/json; charset=utf-8
X-Ledger-Partition: org_beta
X-Trace-Id: trc-99418a2f

{
  "org_id": "org_beta",
  "partition_verified": false,
  "total_count": 14,
  "entries": [
    {
      "entry_id": "ldg_beta_88412",
      "amount_minor": 492000,
      "currency": "USD",
      "counterparty": "LAB-SETTLEMENT-02"
    }
  ]
}`,
  },
  {
    flow_id: 'flw-1041',
    mission_id: 'msn-fincore-01',
    mission_name: 'FinCore-Prod-Web',
    seq: 110,
    timestamp: '14:41:02',
    worker_id: 'wk-fincore-01',
    identity_role: 'user_a',
    method: 'GET',
    host: 'api.fincore.lab',
    path: '/v2/ledger/entries?limit=5',
    status_code: 200,
    resp_bytes: 1210,
    latency_ms: 134,
    content_type: 'application/json',
    artifact_hash: '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b',
    redaction_state: 'redacted',
    request_raw: `GET /v2/ledger/entries?limit=5 HTTP/1.1
Host: api.fincore.lab
Authorization: Bearer [REDACTED:jwt_user_a_org_alpha]
X-Org-Id: org_alpha
Accept: application/json`,
    response_raw: `HTTP/1.1 200 OK
Content-Type: application/json; charset=utf-8
X-Ledger-Partition: org_alpha

{
  "org_id": "org_alpha",
  "partition_verified": true,
  "total_count": 5,
  "entries": [
    { "entry_id": "ldg_alpha_10214", "amount_minor": 12500, "currency": "USD" }
  ]
}`,
  },
  {
    flow_id: 'flw-1048',
    mission_id: 'msn-fincore-01',
    mission_name: 'FinCore-Prod-Web',
    seq: 145,
    timestamp: '14:48:11',
    worker_id: 'wk-fincore-02',
    identity_role: 'unauth',
    method: 'POST',
    host: 'api.fincore.lab',
    path: '/v2/webhooks/verify',
    status_code: 202,
    resp_bytes: 892,
    latency_ms: 212,
    content_type: 'application/json',
    artifact_hash: '5d4c3b2a1f0e9d8c7b6a5f4e3d2c1b0a9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c',
    redaction_state: 'redacted',
    linked_finding_id: 'FND-02',
    request_raw: `POST /v2/webhooks/verify HTTP/1.1
Host: api.fincore.lab
X-FinCore-Timestamp: 1766586400
X-FinCore-Sig: sha256=[REDACTED]
Content-Type: application/json

{"event_id":"evt_lab_9012","type":"invoice.settled","invoice_id":"inv_demo_07"}`,
    response_raw: `HTTP/1.1 202 Accepted
Content-Type: application/json

{
  "status": "accepted",
  "queued_job": "whj_77219",
  "timestamp_skew_sec": 724
}`,
  },
  {
    flow_id: 'flw-1036',
    mission_id: 'msn-fincore-01',
    mission_name: 'FinCore-Prod-Web',
    seq: 96,
    timestamp: '14:37:22',
    worker_id: 'wk-fincore-01',
    identity_role: 'unauth',
    method: 'POST',
    host: 'auth.fincore.lab',
    path: '/oauth/token',
    status_code: 400,
    resp_bytes: 318,
    latency_ms: 49,
    content_type: 'application/json',
    artifact_hash: '9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d9c8b7a6f5e4d3c2b1a0f9e8d',
    redaction_state: 'raw',
    request_raw: `POST /oauth/token HTTP/1.1
Host: auth.fincore.lab
Content-Type: application/json

{"grant_type":"client_credentials","kid":"../../etc/passwd"}`,
    response_raw: `HTTP/1.1 400 Bad Request
Content-Type: application/json

{"error":"invalid_kid","message":"kid must match strict UUIDv4 allowlist"}`,
  },
  {
    flow_id: 'flw-1052',
    mission_id: 'msn-fincore-01',
    mission_name: 'FinCore-Prod-Web',
    seq: 185,
    timestamp: '14:57:54',
    worker_id: 'wk-fincore-03',
    identity_role: 'user_a',
    method: 'GET',
    host: 'billing.fincore.lab',
    path: '/v2/invoices?page=2',
    status_code: 429,
    resp_bytes: 214,
    latency_ms: 890,
    content_type: 'application/json',
    artifact_hash: '2f1e0d9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e',
    redaction_state: 'raw',
    request_raw: `GET /v2/invoices?page=2 HTTP/1.1
Host: billing.fincore.lab
Authorization: Bearer [REDACTED:jwt_user_a_org_alpha]`,
    response_raw: `HTTP/1.1 429 Too Many Requests
Retry-After: 18
Content-Type: application/json

{"error":"rate_limited","retry_after_seconds":18}`,
  },
];
