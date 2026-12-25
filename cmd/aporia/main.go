package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"aporia/internal/benchmark"
	"aporia/internal/host"
	"aporia/internal/kernel"
	"aporia/internal/reportserver"
	"aporia/internal/storage"
)

func main() {
	if err := run(os.Args[1:], os.Stdout, os.Stderr); err != nil {
		fmt.Fprintln(os.Stderr, "aporia:", err)
		os.Exit(1)
	}
}

func run(args []string, stdout, stderr io.Writer) error {
	if len(args) == 0 {
		return errors.New("usage: aporia <record|put-artifact|inspect|bridge|benchmark|replay|serve>")
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	switch args[0] {
	case "serve":
		return reportserver.Command(ctx, args[1:], stderr)
	case "benchmark":
		flags := flag.NewFlagSet("benchmark", flag.ContinueOnError)
		flags.SetOutput(stderr)
		out := flags.String("out", "benchmarks/out", "parent directory for a fresh report")
		if err := flags.Parse(args[1:]); err != nil {
			return err
		}
		if flags.NArg() != 0 {
			return errors.New("benchmark: unexpected positional arguments")
		}
		dir, summary, err := benchmark.Run(ctx, *out)
		if dir != "" {
			fmt.Fprintln(stderr, filepath.Join(dir, "summary.json"))
			err = errors.Join(err, json.NewEncoder(stdout).Encode(summary))
		}
		return err
	case "replay":
		flags := flag.NewFlagSet("replay", flag.ContinueOnError)
		flags.SetOutput(stderr)
		path := flags.String("trace", "", "single-run JSONL trace")
		if err := flags.Parse(args[1:]); err != nil {
			return err
		}
		if *path == "" || flags.NArg() != 0 {
			return errors.New("replay: provide -trace <file.jsonl>")
		}
		file, err := os.Open(*path)
		if err != nil {
			return err
		}
		defer file.Close()
		result, err := benchmark.Replay(file)
		if err != nil {
			return err
		}
		return json.NewEncoder(stdout).Encode(result)
	}
	root := os.Getenv("APORIA_HOME")
	if root == "" {
		root = ".aporia"
	}
	store, err := storage.Open(ctx, storage.Config{
		DatabasePath: filepath.Join(root, "state.db"),
		ArtifactDir:  filepath.Join(root, "artifacts"),
	})
	if err != nil {
		return err
	}
	defer store.Close()
	controller, err := kernel.NewController(store)
	if err != nil {
		return err
	}
	switch args[0] {
	case "record":
		return recordCommand(ctx, args[1:], controller, stdout)
	case "put-artifact":
		return artifactCommand(ctx, args[1:], store, stdout)
	case "inspect":
		return inspectCommand(ctx, args[1:], store, stdout)
	case "bridge":
		return bridgeCommand(ctx, args[1:], store, stderr)
	default:
		return fmt.Errorf("unknown command %q", args[0])
	}
}

func recordCommand(ctx context.Context, args []string, controller *kernel.Controller, stdout io.Writer) error {
	flags := flag.NewFlagSet("record", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	runID := flags.String("run", "", "run id")
	epoch := flags.Uint64("epoch", 0, "epoch")
	eventType := flags.String("type", "run.started", "event type")
	payloadText := flags.String("payload", "{}", "JSON payload")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *runID == "" {
		return errors.New("record: -run is required")
	}
	var payload any
	if err := json.Unmarshal([]byte(*payloadText), &payload); err != nil {
		return fmt.Errorf("record: invalid payload: %w", err)
	}
	result, err := controller.Commit(ctx, kernel.Transition{RunID: *runID, Epoch: *epoch, EventID: newID(), EventType: *eventType, Payload: payload})
	if err != nil {
		return err
	}
	return json.NewEncoder(stdout).Encode(result)
}

func artifactCommand(ctx context.Context, args []string, store *storage.Store, stdout io.Writer) error {
	if len(args) != 1 {
		return errors.New("put-artifact: provide one file path")
	}
	file, err := os.Open(args[0])
	if err != nil {
		return err
	}
	defer file.Close()
	artifact, err := store.PutArtifact(ctx, file)
	if err != nil {
		return err
	}
	return json.NewEncoder(stdout).Encode(artifact)
}

func inspectCommand(ctx context.Context, args []string, store *storage.Store, stdout io.Writer) error {
	flags := flag.NewFlagSet("inspect", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	runID := flags.String("run", "", "run id")
	if err := flags.Parse(args); err != nil {
		return err
	}
	events, err := store.ListEvents(ctx, storage.EventFilter{RunID: *runID, Limit: storage.DefaultEventLimit})
	if err != nil {
		return err
	}
	return json.NewEncoder(stdout).Encode(events)
}

func bridgeCommand(ctx context.Context, args []string, store *storage.Store, stderr io.Writer) error {
	flags := flag.NewFlagSet("bridge", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	runID := flags.String("run", "", "run id")
	epoch := flags.Uint64("epoch", 0, "epoch")
	requestPath := flags.String("request", "", "JSON-RPC request file")
	bridgeExe := flags.String("exe", "bun", "bridge runtime executable")
	bridgeScript := flags.String("script", filepath.Join("runtime", "pi-bridge", "src", "main.ts"), "bridge entrypoint")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *runID == "" || *requestPath == "" {
		return errors.New("bridge: -run and -request are required")
	}
	request, err := os.ReadFile(*requestPath)
	if err != nil {
		return err
	}
	bridgeHost := host.New(nil, nil, store, *runID, *epoch)
	return host.RunBridge(ctx, *bridgeExe, []string{"run", *bridgeScript}, request, bridgeHost, stderr)
}

func newID() string {
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return fmt.Sprintf("event-%d", time.Now().UnixNano())
	}
	return strings.ToLower(fmt.Sprintf("%x", id[:]))
}
