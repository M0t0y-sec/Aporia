import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const readJson = (name) => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
const schemas = fs.readdirSync(path.join(root, 'schemas')).filter(name => name.endsWith('.schema.json')).map(name => 'schemas/' + name);
for (const file of schemas) readJson(file);

const resolveRef = (schemaFile, reference) => {
  const [filePart, pointer] = reference.split('#');
  const target = filePart ? readJson(path.posix.join('schemas', filePart)) : readJson(schemaFile);
  if (!pointer) return target;
  return pointer.slice(1).split('/').reduce((value, segment) => value?.[segment.replaceAll('~1', '/').replaceAll('~0', '~')], target);
};

const matchesType = (value, type) => {
  switch (type) {
    case 'object': return value !== null && typeof value === 'object' && !Array.isArray(value);
    case 'array': return Array.isArray(value);
    case 'integer': return Number.isInteger(value);
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'string': return typeof value === 'string';
    case 'boolean': return typeof value === 'boolean';
    case 'null': return value === null;
    default: return false;
  }
};

function checkSchema(value, schema, schemaFile, at = '$') {
  if (schema.if) {
    let matches = true;
    try { checkSchema(value, schema.if, schemaFile, at); } catch (err) {
      if (!(err instanceof assert.AssertionError)) throw err;
      matches = false;
    }
    const branch = matches ? schema.then : schema.else;
    if (branch) checkSchema(value, branch, schemaFile, at);
  }
  if (schema.$ref) {
    const target = resolveRef(schemaFile, schema.$ref);
    assert.ok(target, at + ': unresolved ref ' + schema.$ref);
    const refFile = schema.$ref.split('#')[0];
    return checkSchema(value, target, refFile ? path.posix.join(path.posix.dirname(schemaFile), refFile) : schemaFile, at);
  }
  if (schema.oneOf) {
    const matches = schema.oneOf.filter((variant) => {
      try { checkSchema(value, variant, schemaFile, at); return true; } catch { return false; }
    }).length;
    assert.equal(matches, 1, at + ': expected exactly one oneOf branch');
    return;
  }
  if (Array.isArray(schema.type)) assert.ok(schema.type.some((type) => matchesType(value, type)), at + ': type mismatch');
  else if (schema.type) assert.ok(matchesType(value, schema.type), at + ': expected ' + schema.type);
  if (schema.const !== undefined) assert.equal(value, schema.const, at + ': const mismatch');
  if (schema.enum) assert.ok(schema.enum.includes(value), at + ': enum mismatch');
  if (typeof value === 'string') {
    if (schema.minLength !== undefined) assert.ok([...value].length >= schema.minLength, at + ': too short');
    if (schema.maxLength !== undefined) assert.ok([...value].length <= schema.maxLength, at + ': too long');
    if (schema.pattern) assert.match(value, new RegExp(schema.pattern), at + ': pattern mismatch');
    if (schema.format === 'date-time') assert.ok(!Number.isNaN(Date.parse(value)), at + ': invalid date-time');
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined) assert.ok(value >= schema.minimum, at + ': below minimum');
    if (schema.maximum !== undefined) assert.ok(value <= schema.maximum, at + ': above maximum');
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined) assert.ok(value.length >= schema.minItems, at + ': too few items');
    if (schema.maxItems !== undefined) assert.ok(value.length <= schema.maxItems, at + ': too many items');
    if (schema.items) value.forEach((item, index) => checkSchema(item, schema.items, schemaFile, at + '[' + index + ']'));
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    if (schema.required) for (const key of schema.required) assert.ok(Object.hasOwn(value, key), at + ': missing ' + key);
    if (schema.maxProperties !== undefined) assert.ok(Object.keys(value).length <= schema.maxProperties, at + ': too many properties');
    for (const [key, item] of Object.entries(value)) {
      if (schema.properties && Object.hasOwn(schema.properties, key)) checkSchema(item, schema.properties[key], schemaFile, at + '.' + key);
      else if (schema.additionalProperties === false) assert.fail(at + ': unexpected property ' + key);
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') checkSchema(item, schema.additionalProperties, schemaFile, at + '.' + key);
    }
  }
}

const request = readJson('fixtures/run-worker-loop.request.json');
assert.equal(request.jsonrpc, '2.0');
assert.equal(request.method, 'run_worker_loop');
assert.equal(request.params.context.protocol_version, 'aporia.v0.1');
assert.equal(request.params.context.request_id, request.id);

const toolCall = readJson('fixtures/tool-call.request.json');
assert.equal(toolCall.method, 'tool_call');
assert.equal(toolCall.params.context.request_id, toolCall.id);

const toolResult = readJson('fixtures/tool-call.response.json');
for (const artifact of toolResult.result.artifacts) {
  assert.match(artifact.artifact_hash, /^[a-f0-9]{64}$/);
  assert.ok(Number.isInteger(artifact.byte_size) && artifact.byte_size >= 0);
  assert.ok(Buffer.byteLength(artifact.preview, 'utf8') <= 4096);
}

const structured = readJson('fixtures/complete-structured.response.json');
assert.equal(structured.result.usage.input_tokens, structured.result.usage.cached_input_tokens + structured.result.usage.uncached_input_tokens);

const eventLines = fs.readFileSync(path.join(root, 'fixtures/worker-events.jsonl'), 'utf8').trim().split(/\r?\n/);
assert.equal(eventLines.length, 4);
for (const line of eventLines) {
  const event = JSON.parse(line);
  assert.equal(event.jsonrpc, '2.0');
  assert.equal(event.params.context.protocol_version, 'aporia.v0.1');
  assert.equal(event.params.context.run_id, 'run-demo-001');
}

const finding = readJson('fixtures/evidence-finding.json');
checkSchema(finding, readJson('schemas/evidence.schema.json'), 'schemas/evidence.schema.json', '$finding');
assert.equal(finding.state, 'observed', 'synthetic finding must not start verified');
assert.notEqual(finding.retest_status, 'passed');

const replay = readJson('fixtures/replay-trace.json');
checkSchema(replay, readJson('schemas/replay.schema.json'), 'schemas/replay.schema.json', '$replay');
assert.ok(replay.events.every((event) => event.run_id === replay.run_id), 'replay event run ids must match');
for (let index = 1; index < replay.events.length; index += 1) {
  assert.ok(replay.events[index - 1].seq < replay.events[index].seq, 'replay seq must strictly increase');
}
assert.equal(replay.usage.input_tokens, replay.usage.cached_input_tokens + replay.usage.uncached_input_tokens);

const benchmark = readJson('fixtures/benchmark-result.json');
checkSchema(benchmark, readJson('schemas/benchmark.schema.json'), 'schemas/benchmark.schema.json', '$benchmark');
assert.equal(benchmark.authorized_fixture, true, 'benchmark fixture must be explicitly authorized synthetic data');
assert.equal(benchmark.usage.input_tokens, benchmark.usage.cached_input_tokens + benchmark.usage.uncached_input_tokens);

const suite = readJson('fixtures/benchmark-suite.v0.1.json');
checkSchema(suite, readJson('schemas/benchmark-suite.schema.json'), 'schemas/benchmark-suite.schema.json', '$suite');
assert.equal(suite.cases.length, 12);
for (const testCase of suite.cases) {
  checkSchema(testCase, readJson('schemas/benchmark-case.schema.json'), 'schemas/benchmark-case.schema.json', '$case.' + testCase.case_id);
  assert.equal(testCase.synthetic_only, true);
  assert.equal(testCase.network_access, false);
  assert.equal(testCase.command_execution, false);
}

const invalidVerified = structuredClone(finding);
invalidVerified.state = 'verified';
assert.throws(() => {
  if (invalidVerified.retest_status !== 'passed' || invalidVerified.refuter_status !== 'supported') {
    throw new Error('verified finding requires passed retest and supported refuter');
  }
}, /requires passed retest/);

const fixtureDir = path.join(root, '../benchmarks/v0.1/fixtures');
const jsonFile = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const regressionSchemaFile = 'schemas/protocol-regression.schema.json';
const regressionSchema = readJson(regressionSchemaFile);
const regressionSpecs = jsonFile(path.join(fixtureDir, 'scenarios.json')).scenarios;
assert.deepEqual(regressionSchema.$defs.scenario_id.enum, regressionSpecs.map(c => c.scenario_id));
// v0.1 scenario entries contain scalars and arrays of scalars.
const definitionHashes = new Map(regressionSpecs.map(s => {
  const canonical = JSON.stringify(s, Object.keys(s).sort())
    .replace(/[<>&\u2028\u2029]/gu, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  return [s.scenario_id, createHash('sha256').update(canonical).digest('hex')];
}));
const regressionDir = path.join(root, '../benchmarks/regressions');
if (fs.existsSync(regressionDir)) {
  for (const entry of fs.readdirSync(regressionDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('regression-')) continue;
    const file = path.join(regressionDir, entry.name, 'fixture.json');
    const bytes = fs.readFileSync(file);
    assert.equal(entry.name, 'regression-' + createHash('sha256').update(bytes).digest('hex'), file + ': content address mismatch');
    const fixture = JSON.parse(bytes.toString('utf8'));
    checkSchema(fixture, regressionSchema, regressionSchemaFile, file);
    assert.equal(new Set(fixture.cases.map(c => c.scenario_id)).size, fixture.cases.length, file + ': duplicate scenarios');
    for (const c of fixture.cases) {
      assert.equal(c.contract_sha256, definitionHashes.get(c.scenario_id), file + ': scenario definition mismatch');
      assert.equal(new Set(c.checkpoints).size, c.checkpoints.length, file + ': duplicate checkpoints');
      assert.ok(!c.source_passed || ['failed', 'cancelled', 'deadline_exceeded'].includes(c.observed_terminal), file + ': unexpected source outcome');
    }
  }
}
const archiveAPI = 'schemas/archive-api.schema.json';
const archiveExample = readJson('fixtures/archive-api.json');
checkSchema(archiveExample, readJson(archiveAPI), archiveAPI, '$archiveAPI');
const controlPlaneAPI = 'schemas/control-plane-api.schema.json';
const controlPlaneSchema = readJson(controlPlaneAPI);
const checkHealth = value => checkSchema(value, controlPlaneSchema, controlPlaneAPI, '$health');
const liveExample = readJson('fixtures/control-plane-health.json');
checkHealth(liveExample);
checkHealth(archiveExample.health);
const controlPlaneExample = readJson('fixtures/control-plane-api.json');
checkSchema(controlPlaneExample, controlPlaneSchema.$defs.liveControlPlaneExample, controlPlaneAPI, '$controlPlaneAPI');
checkHealth(controlPlaneExample.health);
const longStop = { ...controlPlaneExample.sessions[0].steps[0], kind: 'intercept', title: '任务终止', content: 'x'.repeat(17000) };
checkSchema(longStop, controlPlaneSchema.$defs.sessionStep, controlPlaneAPI);
assert.throws(() => checkSchema({ ...longStop, kind: 'message' }, controlPlaneSchema.$defs.sessionStep, controlPlaneAPI), assert.AssertionError);
assert.equal(controlPlaneExample.health.mode, 'live');
assert.equal(controlPlaneExample.health.data_source, 'control_plane');
assert.ok(controlPlaneExample.providers.every((provider) =>
  Object.hasOwn(provider, 'api_key_masked') && !Object.hasOwn(provider, 'raw_api_key') && !Object.hasOwn(provider, 'api_key'),
), 'provider responses must never expose raw keys');
assert.equal(controlPlaneExample.artifact_content.truncated, true);
assert.match(controlPlaneExample.traffic[0].artifact_hash, /^[a-f0-9]{64}$/);
for (const [name, value] of [
  ['provider raw key leak', { ...controlPlaneExample, providers: [{ ...controlPlaneExample.providers[0], raw_api_key: 'test-marker' }] }],
  ['provider api_key leak', { ...controlPlaneExample, providers: [{ ...controlPlaneExample.providers[0], api_key: 'test-marker' }] }],
  ['mission missing target in request', { ...controlPlaneExample, create_mission: { ...controlPlaneExample.create_mission, target: undefined } }],
  ['invalid mission status reason', { ...controlPlaneExample, mission: { ...controlPlaneExample.mission, status_reason: null } }],
  ['missing deleted mission id', { ...controlPlaneExample, delete_mission: { ok: true } }],
  ['unsuccessful delete response', { ...controlPlaneExample, delete_mission: { ...controlPlaneExample.delete_mission, ok: false } }],
  ['invalid continue additional_steps', { ...controlPlaneExample, continue_mission: { ...controlPlaneExample.continue_mission, additional_steps: 0 } }],
  ['unknown continue field', { ...controlPlaneExample, continue_mission: { ...controlPlaneExample.continue_mission, extra: true } }],
  ['invalid retry kind', { ...controlPlaneExample, retry_mission: { ...controlPlaneExample.retry_mission, kind: 'invalid' } }],
  ['invalid retry deadline', { ...controlPlaneExample, retry_mission: { ...controlPlaneExample.retry_mission, deadline_minutes: 0 } }],
  ['invalid approval decision', { ...controlPlaneExample, approval_decision: { decision: 'maybe' } }],
  ['invalid steer request', { ...controlPlaneExample, steer_request: { text: '' } }],
  ['invalid adjudicate decision', { ...controlPlaneExample, adjudicate_finding: { decision: 'approved', reason: 'bad enum' } }],
  ['empty adjudicate reason', { ...controlPlaneExample, adjudicate_finding: { decision: 'verified', reason: '' } }],
  ['invalid scope rule kind', { ...controlPlaneExample, create_scope_rule: { ...controlPlaneExample.create_scope_rule, kind: 'regex' } }],
]) {
  assert.throws(() => checkSchema(value, controlPlaneSchema.$defs.liveControlPlaneExample, controlPlaneAPI, '$controlPlaneAPI.' + name), assert.AssertionError);
}
const rpcSchemaFile = 'schemas/rpc.schema.json';
const rpcSchema = readJson(rpcSchemaFile);
const providerConfig = {
  protocol: 'openai', base_url: 'http://127.0.0.1:18081/v1', model: 'local-test-model',
  api_keys: ['test-placeholder'], max_tokens: 512, timeout_ms: 5000, retry_base_ms: 10, max_retries: 2,
  prefix_cache_enabled: true,
};
checkSchema(providerConfig, rpcSchema.$defs.providerConfig, rpcSchemaFile, '$providerConfig');
assert.throws(
  () => checkSchema({ ...providerConfig, protocol: 'gemini' }, rpcSchema.$defs.providerConfig, rpcSchemaFile, '$providerConfig'),
  assert.AssertionError,
);
const { mode: _mode, ...withoutMode } = liveExample;
for (const invalid of [
  withoutMode,
  { ...liveExample, mode: 'fixture' },
  { ...archiveExample.health, mode: 'live' },
  { ...liveExample, data_source: 'local_fixture' },
  { ...archiveExample.health, pi_bridge: 'ready' },
  { ...archiveExample.health, run_count: -1 },
  { ...liveExample, api_key: 'test-marker' },
  { ...archiveExample.health, constructor: 'test-marker' },
  { ...liveExample, api_base_url: '/api/v1?key=test-marker' },
  { ...liveExample, last_checked: '2026-01-01 (test-marker)' },
]) assert.throws(() => checkHealth(invalid), assert.AssertionError);
assert.throws(() => checkSchema(liveExample, readJson(archiveAPI).$defs.health, archiveAPI), assert.AssertionError);
if (process.argv[3]) {
  const observed = jsonFile(path.resolve(process.argv[3]));
  checkSchema(observed, readJson(archiveAPI), archiveAPI, '$observedAPI');
  checkHealth(observed.health);
}
const summarySchema = 'schemas/benchmark-summary.schema.json';
const ledgerSchema = 'schemas/replay-ledger.schema.json';
const replaySchema = 'schemas/replay.schema.json';
const golden = jsonFile(path.join(fixtureDir, 'golden-summary.json'));
checkSchema(golden, readJson(summarySchema), summarySchema, '$golden');
const ledger = Object.fromEntries(readJson(ledgerSchema).required.map(key => [key, golden[key]]));
checkSchema(ledger, readJson(ledgerSchema), ledgerSchema, '$ledger');

const rowSchema = readJson(replaySchema).$defs.traceEvent;
function checkTrace(file, scenario, expectedDigest) {
  const bytes = fs.readFileSync(file);
  if (expectedDigest !== undefined) {
    const digest = createHash('sha256').update(bytes).digest('hex');
    assert.equal(digest, expectedDigest, file + ': trace_sha256 mismatch');
  }
  const content = bytes.toString('utf8').trimEnd();
  let inserted = 0;
  const terminalOutcomes = [];
  for (const line of content ? content.split(/\r?\n/) : []) {
    const row = JSON.parse(line);
    checkSchema(row, rowSchema, replaySchema, file);
    if (scenario) {
      assert.equal(row.run_id, scenario.run_id, file + ': run mismatch');
      assert.equal(row.epoch, scenario.epoch, file + ': epoch mismatch');
    }
    if (row.replay_outcome) continue;
    inserted++;
    if (row.event_type === 'bridge.response' || row.event_type === 'bridge.error_response') {
      terminalOutcomes.push(row.terminal_status);
    }
  }
  if (scenario) {
    if (scenario.expected_persisted_events !== undefined) {
      assert.equal(inserted, scenario.expected_persisted_events, file + ': persisted event count mismatch');
    } else {
      assert.ok(inserted > 0, file + ': missing recorded events');
    }
    if (scenario.expected_terminal) {
      assert.deepEqual(terminalOutcomes, [scenario.expected_terminal], file + ': terminal outcome mismatch');
    }
  }
  return inserted;
}
for (const name of ['worker-tool-denied', 'idempotent-replay']) {
  checkTrace(path.join(fixtureDir, 'traces', name + '.jsonl'));
}
if (process.argv[2]) {
  const dir = path.resolve(process.argv[2]);
  const report = jsonFile(path.join(dir, 'summary.json'));
  checkSchema(report, readJson(summarySchema), summarySchema, '$report');
  assert.deepEqual(Object.fromEntries(Object.keys(golden).map(key => [key, report[key]])), golden);
  const cases = jsonFile(path.join(fixtureDir, 'scenarios.json')).scenarios;
  assert.deepEqual(report.scenarios.map(c => c.scenario_id), cases.map(c => c.scenario_id));
  assert.ok(report.golden_match && report.scenarios.every(c => c.passed));
  const hasDigests = report.trace_digest_algorithm === 'sha256';
  let events = 0;
  for (const [index, c] of cases.entries()) {
    const digest = report.scenarios[index].trace_sha256;
    assert.equal(digest !== undefined, hasDigests, c.scenario_id + ': inconsistent trace digest metadata');
    events += checkTrace(path.join(dir, 'traces', c.scenario_id + '.jsonl'), c, digest);
  }
  assert.equal(events, report.event_count, 'archived events differ from summary');
  console.log(hasDigests ? 'Verified SHA-256 for ' + cases.length + ' trace files.' : 'Checked event counts, contexts and outcomes for a legacy report without byte digests.');
}
console.log('Validated ' + schemas.length + ' schemas, contract fixtures and benchmark traces.');
