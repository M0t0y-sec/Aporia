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
	"aporia/internal/server"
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
		return errors.New("usage: aporia <record|put-artifact|inspect|bridge|benchmark|replay|trace2fixture|serve|mission>")
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	switch args[0] {
	case "serve":
		if hasReportFlag(args[1:]) {
			return reportserver.Command(ctx, args[1:], stderr)
		}
		return server.Command(ctx, args[1:], stderr)
	case "mission":
		return missionCommand(ctx, args[1:], stdout, stderr)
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
		return replayCommand(args[1:], stdout, stderr)
	case "trace2fixture":
		return traceToFixtureCommand(args[1:], stdout, stderr)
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

func hasReportFlag(args []string) bool {
	for _, arg := range args {
		if arg == "-report" || arg == "--report" ||
			strings.HasPrefix(arg, "-report=") || strings.HasPrefix(arg, "--report=") {
			return true
		}
	}
	return false
}

func missionCommand(ctx context.Context, args []string, stdout, stderr io.Writer) error {
	if len(args) == 0 || args[0] != "run" {
		return errors.New("usage: aporia mission run -name <name> -goal <goal> -target <target> [flags]")
	}
	flags := flag.NewFlagSet("mission run", flag.ContinueOnError)
	flags.SetOutput(stderr)
	name := flags.String("name", "", "mission name")
	kind := flags.String("kind", "web_blackbox", "mission kind (web_blackbox|whitebox_audit|binary_analysis)")
	goal := flags.String("goal", "", "mission goal")
	target := flags.String("target", "", "authorized target URL/IP/CIDR/domain")
	providerID := flags.String("provider", "", "configured provider ID (optional, defaults to active default)")
	budget := flags.Float64("budget", 5, "max budget USD")
	deadline := flags.Int("deadline", 10, "deadline minutes")
	maxSteps := flags.Int("max-steps", 16, "max autonomous steps")
	maxConc := flags.Int("max-concurrency", 2, "max concurrency per target")
	bridgeExe := flags.String("bridge-exe", "bun", "pi-bridge runtime executable")
	bridgeScript := flags.String("bridge-script", filepath.Join("runtime", "pi-bridge", "src", "main.ts"), "pi-bridge entrypoint")
	defaultDockerImage := os.Getenv("APORIA_SANDBOX_IMAGE")
	if defaultDockerImage == "" {
		defaultDockerImage = "aporia-sandbox:v1.0"
	}
	defaultDockerNetwork := os.Getenv("APORIA_DOCKER_NETWORK")
	if defaultDockerNetwork == "" {
		defaultDockerNetwork = "bridge"
	}
	dockerImage := flags.String("docker-image", defaultDockerImage, "sandbox docker image (env APORIA_SANDBOX_IMAGE)")
	dockerNetwork := flags.String("docker-network", defaultDockerNetwork, "docker sandbox network mode (e.g. bridge, host; env APORIA_DOCKER_NETWORK)")
	labLocal := flags.Bool("lab-local", false, "explicitly allow lab-only local command execution when Docker is unavailable")
	allowMock := flags.Bool("allow-mock", false, "explicitly allow offline mock backend when no LLM provider is configured")
	autoApprove := flags.Bool("auto-approve", false, "auto-approve dangerous tool actions in headless mode")
	if err := flags.Parse(args[1:]); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if strings.TrimSpace(*name) == "" || strings.TrimSpace(*goal) == "" || strings.TrimSpace(*target) == "" {
		return errors.New("mission run: -name, -goal and -target are required")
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
	bridge := &kernel.SubprocessBridge{
		Executable: *bridgeExe,
		ScriptPath: *bridgeScript,
		Store:      store,
	}
	runner, err := kernel.NewMissionRunner(kernel.RunnerConfig{
		Store:         store,
		Controller:    controller,
		Bridge:        bridge,
		WorkDirRoot:   filepath.Join(root, "workspaces"),
		AllowLabLocal: *labLocal,
		AllowMock:     *allowMock,
		DockerImage:   *dockerImage,
		DockerNetwork: *dockerNetwork,
		MaxSteps:      *maxSteps,
		AutoApprove:   *autoApprove,
		Stderr:        stderr,
	})
	if err != nil {
		return err
	}
	defer runner.Close()

	mission, err := runner.RunMissionSync(ctx, kernel.CreateMissionInput{
		Name:            *name,
		Kind:            *kind,
		Goal:            *goal,
		Target:          *target,
		BudgetUSD:       *budget,
		DeadlineMinutes: *deadline,
		MaxConcurrency:  *maxConc,
		ModelProfileID:  *providerID,
		MaxSteps:        *maxSteps,
	})
	if err != nil {
		return err
	}
	return json.NewEncoder(stdout).Encode(mission)
}

func newID() string {
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return fmt.Sprintf("event-%d", time.Now().UnixNano())
	}
	return strings.ToLower(fmt.Sprintf("%x", id[:]))
}
