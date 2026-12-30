//go:build !windows

package executor

import (
	"bytes"
	"context"
	"errors"
	"os/exec"
	"syscall"
	"time"
)

func runManagedCommand(ctx context.Context, spec CommandSpec) (CommandOutput, error) {
	timeout := spec.Timeout
	if timeout <= 0 {
		timeout = defaultCommandTimeout
	}
	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	cmd := exec.Command(spec.Command, spec.Args...)
	cmd.Dir = spec.Dir
	cmd.Env = spec.Env
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}

	stdout := newLimitedBuffer(defaultMaxOutputBytes)
	stderr := newLimitedBuffer(defaultMaxOutputBytes)
	cmd.Stdout = stdout
	cmd.Stderr = stderr

	start := time.Now()
	if err := cmd.Start(); err != nil {
		return CommandOutput{}, err
	}

	waitCh := make(chan error, 1)
	go func() {
		waitCh <- cmd.Wait()
	}()

	var waitErr error
	timedOut := false
	cancelled := false
	select {
	case waitErr = <-waitCh:
	case <-runCtx.Done():
		if errors.Is(runCtx.Err(), context.DeadlineExceeded) {
			timedOut = true
		} else {
			cancelled = true
		}
		if spec.OnCancel != nil {
			spec.OnCancel()
		}
		if cmd.Process != nil {
			_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
			_ = cmd.Process.Kill()
		}
		waitErr = <-waitCh
	}

	out := CommandOutput{
		Stdout:    bytes.Clone(stdout.Bytes()),
		Stderr:    bytes.Clone(stderr.Bytes()),
		Truncated: stdout.truncated || stderr.truncated,
		Duration:  time.Since(start),
		TimedOut:  timedOut,
		Cancelled: cancelled,
	}
	if cmd.ProcessState != nil {
		out.ExitCode = cmd.ProcessState.ExitCode()
	}
	if timedOut {
		return out, context.DeadlineExceeded
	}
	if cancelled {
		return out, ctx.Err()
	}
	return out, waitErr
}
