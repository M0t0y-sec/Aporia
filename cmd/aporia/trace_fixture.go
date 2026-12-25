package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"

	"aporia/internal/benchmark"
)

func traceToFixtureCommand(args []string, stdout, stderr io.Writer) error {
	flags := flag.NewFlagSet("trace2fixture", flag.ContinueOnError)
	flags.SetOutput(stderr)
	report := flags.String("report", "", "completed v0.1 synthetic report directory")
	runID := flags.String("run", "", "select a single archived run (default: all failed assertions)")
	out := flags.String("out", "benchmarks/regressions", "parent directory for content-addressed fixtures")
	strict := flags.Bool("require-digests", false, "require SHA-256 trace digests for export and future checks")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *report == "" || *out == "" || flags.NArg() != 0 {
		return errors.New("trace2fixture: provide -report <directory>, optionally -run <id> and -out <directory>")
	}
	path, err := benchmark.ExportRegression(*report, *runID, *out, *strict)
	if err != nil {
		return err
	}
	if path == "" {
		_, err = fmt.Fprintln(stderr, "No failed scenarios in the report.")
		return err
	}
	_, err = fmt.Fprintln(stdout, path)
	return err
}

func replayCommand(args []string, stdout, stderr io.Writer) error {
	flags := flag.NewFlagSet("replay", flag.ContinueOnError)
	flags.SetOutput(stderr)
	trace := flags.String("trace", "", "single-run JSONL trace")
	fixture := flags.String("fixture", "", "protocol regression fixture")
	report := flags.String("report", "", "candidate benchmark archive for the fixture")
	strict := flags.Bool("require-digests", false, "require SHA-256 digests in the candidate archive")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return errors.New("replay: unexpected positional arguments")
	}
	if *trace != "" && *fixture == "" && *report == "" && !*strict {
		file, err := os.Open(*trace)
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
	if *trace != "" || *fixture == "" || *report == "" {
		return errors.New("replay: use -trace <file.jsonl> or -fixture <fixture.json> -report <directory>")
	}
	check, err := benchmark.VerifyRegression(*fixture, *report, *strict)
	if err != nil {
		return err
	}
	if err = json.NewEncoder(stdout).Encode(check); err != nil {
		return err
	}
	if !check.Passed {
		return errors.New("replay: regression checks failed")
	}
	return nil
}
