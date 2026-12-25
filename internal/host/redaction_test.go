package host

import (
	"bytes"
	"encoding/json"
	"testing"
)

func TestAuditSummariesDropFreeText(t *testing.T) {
	const secret = "private external echo"
	input := []byte(`{"params":{"context":{"cancel":{"requested":true,"reason":"private external echo"}},"terminal":{"status":"failed","reason":"private external echo"},"error":{"code":"tool_error","message":"private external echo"},"result":{"status":"error","summary":"private external echo","error":{"code":"tool_error","message":"private external echo"},"artifacts":[{"artifact_hash":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","byte_size":4,"preview":"private external echo"}]}}}`)
	notice := summarizeNotification("tool_result", input)
	failure := summarizeResponse([]byte(`{"id":"test","error":{"code":"protocol_error","message":"private external echo"}}`))
	ok := summarizeResponse([]byte(`{"id":"test","result":{"terminal":{"status":"completed","reason":"private external echo"},"data":"private external echo","usage":{"input_tokens":3,"cached_input_tokens":1,"uncached_input_tokens":2,"output_tokens":0}}}`))
	for _, data := range [][]byte{notice, failure, ok} {
		if !json.Valid(data) || bytes.Contains(data, []byte(secret)) {
			t.Fatalf("invalid or unredacted audit summary: %s", data)
		}
	}
	if !bytes.Contains(ok, []byte(`"terminal_status":"completed"`)) || !bytes.Contains(ok, []byte(`"cached_input_tokens":1`)) {
		t.Fatalf("missing replay metadata: %s", ok)
	}
}
