package main

import (
	"context"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"aporia/internal/reportserver"
)

// The container entry point exposes only the read-only archive service.
func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := reportserver.Command(ctx, os.Args[1:], os.Stderr); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
