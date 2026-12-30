//go:build windows

package executor

import (
	"bytes"
	"context"
	"errors"
	"os/exec"
	"syscall"
	"time"
	"unsafe"
)

const (
	jobObjectExtendedLimitInformationClass = 9
	jobObjectLimitKillOnJobClose           = 0x00002000
	processSetQuota                        = 0x0100
	processTerminate                       = 0x0001
)

var (
	kernel32DLL              = syscall.NewLazyDLL("kernel32.dll")
	procCreateJobObjectW     = kernel32DLL.NewProc("CreateJobObjectW")
	procSetInformationJobObj = kernel32DLL.NewProc("SetInformationJobObject")
	procAssignProcessToJob   = kernel32DLL.NewProc("AssignProcessToJobObject")
	procTerminateJobObject   = kernel32DLL.NewProc("TerminateJobObject")
	procOpenProcess          = kernel32DLL.NewProc("OpenProcess")
	procCloseHandle          = kernel32DLL.NewProc("CloseHandle")
)

type ioCounters struct {
	ReadOperationCount  uint64
	WriteOperationCount uint64
	OtherOperationCount uint64
	ReadTransferCount   uint64
	WriteTransferCount  uint64
	OtherTransferCount  uint64
}

type jobObjectBasicLimitInformation struct {
	PerProcessUserTimeLimit int64
	PerJobUserTimeLimit     int64
	LimitFlags              uint32
	MinimumWorkingSetSize   uintptr
	MaximumWorkingSetSize   uintptr
	ActiveProcessLimit      uint32
	Affinity                uintptr
	PriorityClass           uint32
	SchedulingClass         uint32
}

type jobObjectExtendedLimitInformation struct {
	BasicLimitInformation jobObjectBasicLimitInformation
	IoInfo                ioCounters
	ProcessMemoryLimit    uintptr
	JobMemoryLimit        uintptr
	PeakProcessMemoryUsed uintptr
	PeakJobMemoryUsed     uintptr
}

func createKillOnCloseJob() (syscall.Handle, error) {
	handle, _, err := procCreateJobObjectW.Call(0, 0)
	if handle == 0 {
		return 0, err
	}
	var info jobObjectExtendedLimitInformation
	info.BasicLimitInformation.LimitFlags = jobObjectLimitKillOnJobClose
	ok, _, setErr := procSetInformationJobObj.Call(
		handle,
		jobObjectExtendedLimitInformationClass,
		uintptr(unsafe.Pointer(&info)),
		unsafe.Sizeof(info),
	)
	if ok == 0 {
		_, _, _ = procCloseHandle.Call(handle)
		return 0, setErr
	}
	return syscall.Handle(handle), nil
}

func assignPIDToJob(job syscall.Handle, pid int) {
	if job == 0 || pid <= 0 {
		return
	}
	procHandle, _, _ := procOpenProcess.Call(processSetQuota|processTerminate, 0, uintptr(uint32(pid)))
	if procHandle == 0 {
		return
	}
	defer func() { _, _, _ = procCloseHandle.Call(procHandle) }()
	_, _, _ = procAssignProcessToJob.Call(uintptr(job), procHandle)
}

func terminateAndCloseJob(job syscall.Handle) {
	if job == 0 {
		return
	}
	_, _, _ = procTerminateJobObject.Call(uintptr(job), 1)
	_, _, _ = procCloseHandle.Call(uintptr(job))
}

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

	stdout := newLimitedBuffer(defaultMaxOutputBytes)
	stderr := newLimitedBuffer(defaultMaxOutputBytes)
	cmd.Stdout = stdout
	cmd.Stderr = stderr

	job, jobErr := createKillOnCloseJob()
	if jobErr != nil {
		job = 0
	}

	start := time.Now()
	if err := cmd.Start(); err != nil {
		if job != 0 {
			_, _, _ = procCloseHandle.Call(uintptr(job))
		}
		return CommandOutput{}, err
	}
	if job != 0 && cmd.Process != nil {
		assignPIDToJob(job, cmd.Process.Pid)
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
		if job != 0 {
			// Ensure any lingering grandchildren are terminated when the root exits.
			terminateAndCloseJob(job)
		}
	case <-runCtx.Done():
		if errors.Is(runCtx.Err(), context.DeadlineExceeded) {
			timedOut = true
		} else {
			cancelled = true
		}
		if spec.OnCancel != nil {
			spec.OnCancel()
		}
		if job != 0 {
			terminateAndCloseJob(job)
		}
		if cmd.Process != nil {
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
