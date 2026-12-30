package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
)

// MissionState contains only the fields needed for lifecycle commands. Recovery
// must not load every mission's evidence and transcript at server startup.
type MissionState struct {
	MissionID string
	RunID     string
	Epoch     uint64
	Status    string
}

const missionStates = `(SELECT mission_id, run_id, epoch, status FROM missions
	UNION ALL SELECT mission_id, run_id, epoch, 'deleting' FROM deleted_missions WHERE workspace_removed = 0)`

func (store *Store) GetMissionState(ctx context.Context, id string) (MissionState, error) {
	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	var m MissionState
	if store.closed {
		return m, ErrClosed
	}
	err := store.readerDB.QueryRowContext(ctx, `SELECT * FROM `+missionStates+` WHERE mission_id = ?`, id).
		Scan(&m.MissionID, &m.RunID, &m.Epoch, &m.Status)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return m, err
}

func (store *Store) MissionsForRecovery(ctx context.Context) ([]MissionState, error) {
	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	if store.closed {
		return nil, ErrClosed
	}
	rows, err := store.readerDB.QueryContext(ctx, `SELECT * FROM `+missionStates+`
		WHERE status IN ('running', 'awaiting_approval', 'deleting') ORDER BY mission_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var result []MissionState
	for rows.Next() {
		var m MissionState
		if err := rows.Scan(&m.MissionID, &m.RunID, &m.Epoch, &m.Status); err != nil {
			return nil, err
		}
		result = append(result, m)
	}
	return result, rows.Err()
}

// GetMissionOriginalMaxSteps reads the max_steps recorded when the run was created.
func (store *Store) GetMissionOriginalMaxSteps(ctx context.Context, runID string) int {
	store.stateMu.RLock()
	defer store.stateMu.RUnlock()
	if store.closed {
		return 0
	}
	var maxSteps int
	if err := store.readerDB.QueryRowContext(ctx,
		`SELECT COALESCE(CAST(json_extract(CAST(payload AS TEXT), '$.max_steps') AS INTEGER), 0)
		FROM events WHERE run_id = ? AND event_type = 'mission.created' ORDER BY sequence ASC LIMIT 1`, runID,
	).Scan(&maxSteps); err != nil {
		return 0
	}
	if maxSteps < 0 {
		return 0
	}
	return maxSteps
}

func projectMissionContinuedTx(ctx context.Context, tx *sql.Tx, event Event, ts string) error {
	var p struct {
		DeadlineMinutes int    `json:"deadline_minutes"`
		ModelProfileID  string `json:"model_profile_id"`
	}
	if err := json.Unmarshal(event.Payload, &p); err != nil {
		return err
	}
	res, err := tx.ExecContext(ctx, `
		UPDATE missions
		SET epoch = ?, status = 'running', status_reason = '',
			model_profile_id = CASE WHEN ? != '' THEN ? ELSE model_profile_id END,
			updated_at = ?
		WHERE run_id = ? AND status IN ('failed', 'aborted', 'completed', 'paused')`,
		int64(event.Epoch), p.ModelProfileID, p.ModelProfileID, ts, event.RunID)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n == 0 {
		return fmt.Errorf("%w: mission is already active", ErrMissionConflict)
	}
	if p.DeadlineMinutes > 0 {
		var raw string
		if err := tx.QueryRowContext(ctx, `SELECT roe_json FROM missions WHERE run_id = ?`, event.RunID).Scan(&raw); err == nil {
			var roe MissionRoE
			if err := json.Unmarshal([]byte(raw), &roe); err == nil {
				roe.FailClosed = true
				roe.DeadlineMinutes = p.DeadlineMinutes
				if updated, err := json.Marshal(roe); err == nil {
					if _, err := tx.ExecContext(ctx, `UPDATE missions SET roe_json = ?, updated_at = ? WHERE run_id = ?`, string(updated), ts, event.RunID); err != nil {
						return err
					}
				}
			}
		}
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE sessions SET status = CASE WHEN role = 'verifier' THEN 'pending' ELSE 'running' END, updated_at = ?
		WHERE run_id = ?`, ts, event.RunID); err != nil {
		return err
	}
	return updateMissionWorkersTx(ctx, tx, event.RunID, ts, func(workers []WorkerNode) []WorkerNode {
		for i := range workers {
			if workers[i].Role == "verifier" {
				workers[i].Status = "idle"
			} else {
				workers[i].Status = "active"
			}
		}
		return workers
	})
}

func projectMissionDeletionTx(ctx context.Context, tx *sql.Tx, runID string) error {
	// Check the state inside the same single-writer transaction as the delete.
	res, err := tx.ExecContext(ctx, `INSERT INTO deleted_missions(mission_id, run_id, epoch)
		SELECT mission_id, run_id, epoch FROM missions WHERE run_id = ?
		AND status IN ('failed', 'completed', 'aborted', 'paused')`, runID)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n == 0 {
		return fmt.Errorf("%w: abort the mission before deleting it", ErrMissionConflict)
	}
	for _, table := range missionProjectionTables {
		if _, err := tx.ExecContext(ctx, "DELETE FROM "+table+" WHERE run_id = ?", runID); err != nil {
			return err
		}
	}
	return nil
}

func projectMissionStatusTx(ctx context.Context, tx *sql.Tx, event Event, seq int64, ts, status, reason string) error {
	if _, err := tx.ExecContext(ctx, `UPDATE missions SET status = ?, status_reason = ?, updated_at = ? WHERE run_id = ?`,
		status, reason, ts, event.RunID); err != nil {
		return err
	}
	return projectStoppedSessionsTx(ctx, tx, event.RunID, event.Epoch, seq, ts, status, reason)
}

// TerminationStepID identifies one terminal transcript entry per run and epoch,
// including transcripts reconstructed from older logs without a session.step.
func TerminationStepID(runID string, epoch uint64) string {
	return fmt.Sprintf("stop-%s-%d", runID, epoch)
}

func projectStoppedSessionsTx(ctx context.Context, tx *sql.Tx, runID string, epoch uint64, seq int64, ts, status, reason string) error {
	var sessionStatus string
	switch status {
	case "failed", "aborted":
		sessionStatus = "blocked"
	case "completed":
		sessionStatus = "done"
	case "paused":
		sessionStatus = "paused"
	default:
		return nil
	}
	var workerID string
	err := tx.QueryRowContext(ctx, `SELECT session_id FROM sessions WHERE run_id = ? AND role = 'worker'
		ORDER BY updated_at DESC, session_id LIMIT 1`, runID).Scan(&workerID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE sessions SET status = ?, updated_at = ? WHERE run_id = ?
		AND (status NOT IN ('done', 'blocked') OR (session_id = ? AND ? != 'paused'))`,
		sessionStatus, ts, runID, workerID, sessionStatus); err != nil {
		return err
	}
	if sessionStatus != "blocked" || workerID == "" || reason == "" {
		return nil
	}
	// A live runner emits the step before the terminal event for SSE consumers.
	// Old logs carry just the reason. Recover it at the status event's position.
	_, err = tx.ExecContext(ctx, `INSERT INTO session_steps(id, session_id, mission_id, run_id, seq,
		timestamp, kind, actor, title, content)
		SELECT ?, session_id, mission_id, run_id, ?, ?, 'intercept', 'system', '任务终止', ?
		FROM sessions WHERE session_id = ?
		ON CONFLICT(id) DO UPDATE SET content = excluded.content, seq = excluded.seq, timestamp = excluded.timestamp
		WHERE (SELECT event_type FROM events WHERE sequence = session_steps.seq) != 'session.step'`,
		TerminationStepID(runID, epoch), seq, ts, reason, workerID)
	return err
}

func migrateV4ToV5Tx(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx, deletedMissionsSQL); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `ALTER TABLE missions ADD COLUMN status_reason TEXT NOT NULL DEFAULT ''`); err != nil {
		return err
	}
	const lastStatusEvent = `SELECT sequence FROM events WHERE events.run_id = missions.run_id AND event_type IN ('mission.created',
			'mission.status_changed', 'controller.mission_paused', 'controller.mission_resumed', 'controller.emergency_kill')
		ORDER BY sequence DESC LIMIT 1`
	if _, err := tx.ExecContext(ctx, `UPDATE missions SET status_reason = COALESCE((
		SELECT CASE event_type WHEN 'controller.emergency_kill' THEN '任务已被操作者中止'
			WHEN 'mission.status_changed' THEN json_extract(CAST(payload AS TEXT), '$.reason') END
		FROM events WHERE sequence = (`+lastStatusEvent+`)), '')`); err != nil {
		return err
	}
	rows, err := tx.QueryContext(ctx, `SELECT missions.run_id, missions.epoch,
		COALESCE(e.sequence, current_seq), COALESCE(e.created_at, updated_at), status, status_reason
		FROM missions LEFT JOIN events e ON e.sequence = (`+lastStatusEvent+`)
		WHERE status IN ('failed','aborted','completed')`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var runID, ts, status, reason string
		var epoch uint64
		var seq int64
		if err := rows.Scan(&runID, &epoch, &seq, &ts, &status, &reason); err != nil {
			return err
		}
		if err := projectStoppedSessionsTx(ctx, tx, runID, epoch, seq, ts, status, reason); err != nil {
			return err
		}
	}
	return rows.Err()
}
