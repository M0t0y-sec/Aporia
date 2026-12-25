package benchmark

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"

	"aporia/internal/storage"
)

func TestArchiveEventExposesOnlyReferenceMetadata(t *testing.T) {
	const marker = "private fixture contents"
	row := TraceEvent{Seq: 6, RunID: "run", EventID: "event", Type: "artifact.linked", Actor: "benchmark",
		Digest: strings.Repeat("b", 64), Summary: marker,
		Refs: []storage.ArtifactRef{{ArtifactHash: strings.Repeat("a", 64), ByteSize: 32, Preview: marker, MediaType: marker}},
	}
	var a Archive
	index := map[string]int{}
	event, err := a.event(row, index)
	if err != nil {
		t.Fatal(err)
	}
	data, err := json.Marshal(event)
	if err != nil || bytes.Contains(data, []byte(marker)) {
		t.Fatalf("unexpected event projection: %s, %v", data, err)
	}
	if len(a.Artifacts) != 1 || a.Artifacts[0].References[0].Sequence != 6 || event.Artifacts[0].RedactionState != "redacted" {
		t.Fatal("missing redacted reference")
	}
	row.Refs[0].ByteSize++
	if _, err = a.event(row, index); err == nil {
		t.Fatal("accepted two sizes for one hash")
	}
}
