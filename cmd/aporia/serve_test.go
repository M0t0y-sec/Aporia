package main

import (
	"io"
	"os"
	"path/filepath"
	"testing"
)

func TestServeRejectsMissingArchiveWithoutOpeningState(t *testing.T) {
	t.Chdir("../..")
	dir := t.TempDir()
	state := filepath.Join(dir, "normal-state")
	t.Setenv("APORIA_HOME", state)
	if err := run([]string{"serve", "-report", filepath.Join(dir, "missing")}, io.Discard, io.Discard); err == nil {
		t.Fatal("opened missing archive")
	}
	if _, err := os.Stat(state); !os.IsNotExist(err) {
		t.Fatal("serve opened the writable state directory")
	}
}
