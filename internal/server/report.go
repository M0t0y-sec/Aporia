package server

import (
	"context"
	"fmt"
	"strings"
	"time"

	"aporia/internal/storage"
)

// ReportSummary aggregates mission findings and traffic statistics.
type ReportSummary struct {
	TotalFindings int `json:"total_findings"`
	VerifiedCount int `json:"verified_count"`
	ReviewCount   int `json:"review_count"`
	RefutedCount  int `json:"refuted_count"`
	TrafficCount  int `json:"traffic_count"`
}

// ReportTrafficRef is a redacted traffic reference included in exported reports.
type ReportTrafficRef struct {
	FlowID         string `json:"flow_id"`
	Method         string `json:"method"`
	Host           string `json:"host"`
	Path           string `json:"path"`
	StatusCode     int    `json:"status_code"`
	ArtifactHash   string `json:"artifact_hash"`
	RedactionState string `json:"redaction_state"`
}

// MissionReport is the structured JSON export matching control-plane-api.schema.json.
type MissionReport struct {
	MissionID   string             `json:"mission_id"`
	RunID       string             `json:"run_id"`
	Name        string             `json:"name"`
	Kind        string             `json:"kind"`
	Goal        string             `json:"goal"`
	Target      string             `json:"target"`
	Status      string             `json:"status"`
	GeneratedAt string             `json:"generated_at"`
	Summary     ReportSummary      `json:"summary"`
	Assets      []storage.Asset    `json:"assets"`
	Findings    []storage.Finding  `json:"findings"`
	TrafficRefs []ReportTrafficRef `json:"traffic_refs"`
}

// BuildMissionReport builds a deterministic penetration test report from SQLite projections.
func BuildMissionReport(ctx context.Context, store *storage.Store, missionID string) (MissionReport, error) {
	mission, err := store.GetMission(ctx, missionID)
	if err != nil {
		return MissionReport{}, err
	}
	traffic, err := store.ListTraffic(ctx, missionID)
	if err != nil {
		return MissionReport{}, err
	}
	summary := ReportSummary{
		TotalFindings: len(mission.Findings),
		TrafficCount:  len(traffic),
	}
	for _, f := range mission.Findings {
		switch f.State {
		case "verified":
			summary.VerifiedCount++
		case "refuted":
			summary.RefutedCount++
		default:
			summary.ReviewCount++
		}
	}
	refs := make([]ReportTrafficRef, 0, len(traffic))
	for _, fl := range traffic {
		refs = append(refs, ReportTrafficRef{
			FlowID:         fl.FlowID,
			Method:         fl.Method,
			Host:           fl.Host,
			Path:           fl.Path,
			StatusCode:     fl.StatusCode,
			ArtifactHash:   fl.ArtifactHash,
			RedactionState: fl.RedactionState,
		})
	}
	assets := mission.Assets
	if assets == nil {
		assets = []storage.Asset{}
	}
	findings := mission.Findings
	if findings == nil {
		findings = []storage.Finding{}
	}
	return MissionReport{
		MissionID:   mission.MissionID,
		RunID:       mission.RunID,
		Name:        mission.Name,
		Kind:        mission.Kind,
		Goal:        mission.Goal,
		Target:      mission.Target,
		Status:      mission.Status,
		GeneratedAt: time.Now().UTC().Format(time.RFC3339Nano),
		Summary:     summary,
		Assets:      assets,
		Findings:    findings,
		TrafficRefs: refs,
	}, nil
}

// RenderMarkdownReport renders a MissionReport as a clean penetration testing Markdown report.
func RenderMarkdownReport(r MissionReport) string {
	var b strings.Builder
	fmt.Fprintf(&b, "# Aporia Penetration Test Report — %s\n\n", r.Name)
	fmt.Fprintf(&b, "- **Mission ID**: `%s`\n", r.MissionID)
	fmt.Fprintf(&b, "- **Run ID**: `%s`\n", r.RunID)
	fmt.Fprintf(&b, "- **Kind**: `%s`\n", r.Kind)
	fmt.Fprintf(&b, "- **Target**: `%s`\n", r.Target)
	fmt.Fprintf(&b, "- **Status**: `%s`\n", r.Status)
	fmt.Fprintf(&b, "- **Generated At**: `%s`\n\n", r.GeneratedAt)

	fmt.Fprintf(&b, "## Goal\n\n%s\n\n", r.Goal)

	b.WriteString("## Summary\n\n")
	b.WriteString("| Total Findings | Verified | Needs Review | Refuted | Traffic Flows |\n")
	b.WriteString("| --- | --- | --- | --- | --- |\n")
	fmt.Fprintf(&b, "| %d | %d | %d | %d | %d |\n\n",
		r.Summary.TotalFindings, r.Summary.VerifiedCount, r.Summary.ReviewCount, r.Summary.RefutedCount, r.Summary.TrafficCount)

	b.WriteString("## Target Assets\n\n")
	if len(r.Assets) == 0 {
		b.WriteString("_No assets recorded._\n\n")
	} else {
		for _, a := range r.Assets {
			fmt.Fprintf(&b, "- **`%s`** (%s) — `%s`\n", a.AssetID, a.Kind, a.Address)
		}
		b.WriteString("\n")
	}

	b.WriteString("## Findings\n\n")
	if len(r.Findings) == 0 {
		b.WriteString("_No findings recorded._\n\n")
	} else {
		for _, f := range r.Findings {
			fmt.Fprintf(&b, "### [%s] %s\n\n", strings.ToUpper(f.Severity), f.Title)
			fmt.Fprintf(&b, "- **Finding ID**: `%s`\n", f.FindingID)
			fmt.Fprintf(&b, "- **State**: `%s` (Verification `L%d`, Provenance `%s`, Retest `%s`, Refuter `%s`)\n",
				f.State, f.VerificationLevel, f.Provenance, f.RetestStatus, f.RefuterStatus)
			if f.CWE != "" {
				fmt.Fprintf(&b, "- **CWE**: `%s`\n", f.CWE)
			}
			if f.Summary != "" {
				fmt.Fprintf(&b, "\n%s\n", f.Summary)
			}
			if f.ImpactProof != "" {
				fmt.Fprintf(&b, "\n**Impact Proof**: %s\n", f.ImpactProof)
			}
			if f.AdjudicationNote != "" {
				fmt.Fprintf(&b, "\n**Operator Adjudication Note**: %s\n", f.AdjudicationNote)
			}
			if f.ReproductionSpec.Command != "" {
				fmt.Fprintf(&b, "\n**Reproduction** (`%s`):\n\n```text\n%s\n```\n", f.ReproductionSpec.Mode, f.ReproductionSpec.Command)
				if f.ReproductionSpec.SuccessCriteria != "" {
					fmt.Fprintf(&b, "Success criteria: `%s`\n", f.ReproductionSpec.SuccessCriteria)
				}
			}
			if len(f.Receipts) > 0 {
				b.WriteString("\n**Evidence Receipts**:\n")
				for _, rcpt := range f.Receipts {
					fmt.Fprintf(&b, "- `%s` · SHA-256 `%s` (verified=%v, %d bytes)\n",
						rcpt.ReceiptID, rcpt.ArtifactRef.ArtifactHash, rcpt.SHA256Verified, rcpt.ArtifactRef.ByteSize)
				}
			}
			b.WriteString("\n")
		}
	}

	b.WriteString("## Redacted Traffic References\n\n")
	if len(r.TrafficRefs) == 0 {
		b.WriteString("_No HTTP traffic captured._\n")
	} else {
		b.WriteString("| Flow ID | Method | Host | Path | Status | Artifact SHA-256 | Redaction |\n")
		b.WriteString("| --- | --- | --- | --- | --- | --- | --- |\n")
		for _, tr := range r.TrafficRefs {
			fmt.Fprintf(&b, "| `%s` | %s | `%s` | `%s` | %d | `%s` | `%s` |\n",
				tr.FlowID, tr.Method, tr.Host, tr.Path, tr.StatusCode, tr.ArtifactHash, tr.RedactionState)
		}
	}
	return b.String()
}
