package server

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"aporia/internal/kernel"
	"aporia/internal/storage"
)

// Command starts the live Aporia HTTP/SSE control-plane server.
func Command(ctx context.Context, args []string, stderr io.Writer) error {
	flags := flag.NewFlagSet("serve", flag.ContinueOnError)
	flags.SetOutput(stderr)
	defaultDockerImage := os.Getenv("APORIA_SANDBOX_IMAGE")
	if defaultDockerImage == "" {
		defaultDockerImage = "aporia-sandbox:v1.0"
	}
	defaultDockerNetwork := os.Getenv("APORIA_DOCKER_NETWORK")
	if defaultDockerNetwork == "" {
		defaultDockerNetwork = "bridge"
	}
	address := flags.String("listen", "127.0.0.1:8080", "TCP listen address")
	bridgeExe := flags.String("bridge-exe", "bun", "pi-bridge runtime executable")
	bridgeScript := flags.String("bridge-script", filepath.Join("runtime", "pi-bridge", "src", "main.ts"), "pi-bridge entrypoint")
	dockerImage := flags.String("docker-image", defaultDockerImage, "sandbox docker image (env APORIA_SANDBOX_IMAGE)")
	dockerNetwork := flags.String("docker-network", defaultDockerNetwork, "docker sandbox network mode (e.g. bridge, host; env APORIA_DOCKER_NETWORK)")
	webDir := flags.String("web-dir", "", "optional built frontend SPA directory to serve on the same port (e.g. web/dist)")
	labLocal := flags.Bool("lab-local", false, "explicitly allow lab-only local command execution when Docker is unavailable")
	allowMock := flags.Bool("allow-mock", false, "explicitly allow offline mock backend when no LLM provider is configured")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if flags.NArg() != 0 {
		return errors.New("serve: unexpected positional arguments")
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
		return fmt.Errorf("serve: open storage: %w", err)
	}
	defer store.Close()

	controller, err := kernel.NewController(store)
	if err != nil {
		return fmt.Errorf("serve: init controller: %w", err)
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
		Stderr:        stderr,
	})
	if err != nil {
		return fmt.Errorf("serve: init runner: %w", err)
	}
	defer runner.Close()

	var lc net.ListenConfig
	listener, err := lc.Listen(ctx, "tcp", *address)
	if err != nil {
		return fmt.Errorf("serve: listen: %w", err)
	}
	defer listener.Close()
	if err := runner.RecoverInterrupted(ctx); err != nil {
		return fmt.Errorf("serve: recover interrupted missions: %w", err)
	}
	srv := &http.Server{
		Handler:           Handler(Dependencies{Store: store, Runner: runner, WebDir: *webDir}),
		ReadHeaderTimeout: 5 * time.Second,
		WriteTimeout:      0, // Live SSE streams stay open until client disconnect or terminal event.
		IdleTimeout:       time.Minute,
		MaxHeaderBytes:    32 << 10,
	}
	if *webDir != "" {
		fmt.Fprintf(stderr, "Serving Aporia live control plane + SPA (%s) at http://%s\n", *webDir, listener.Addr())
	} else {
		fmt.Fprintf(stderr, "Serving Aporia live control plane at http://%s%s\n", listener.Addr(), apiPrefix)
	}
	done := make(chan error, 1)
	go func() { done <- srv.Serve(listener) }()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		err := srv.Shutdown(shutdownCtx)
		if err != nil {
			_ = srv.Close()
		}
		if serveErr := <-done; !errors.Is(serveErr, http.ErrServerClosed) {
			return errors.Join(err, serveErr)
		}
		return err
	}
}
