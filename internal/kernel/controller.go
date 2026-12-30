package kernel

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"aporia/internal/storage"
)

type EventSink interface {
	AppendEvent(context.Context, storage.Event) (storage.AppendResult, error)
}

type Controller struct {
	store EventSink
	now   func() time.Time
}

type Transition struct {
	RunID     string
	Epoch     uint64
	EventID   string
	EventType string
	Payload   any
	Artifacts []storage.ArtifactRef
}

func NewController(store EventSink) (*Controller, error) {
	if store == nil {
		return nil, errors.New("kernel: store is required")
	}
	return &Controller{store: store, now: time.Now}, nil
}

func (controller *Controller) Commit(ctx context.Context, transition Transition) (storage.AppendResult, error) {
	if ctx == nil {
		return storage.AppendResult{}, errors.New("kernel: context is required")
	}
	if strings.TrimSpace(transition.RunID) == "" || strings.TrimSpace(transition.EventID) == "" || strings.TrimSpace(transition.EventType) == "" {
		return storage.AppendResult{}, errors.New("kernel: run id, event id and event type are required")
	}
	if transition.Epoch > uint64(^uint64(0)>>1) {
		return storage.AppendResult{}, errors.New("kernel: epoch exceeds supported range")
	}
	payload, err := json.Marshal(transition.Payload)
	if err != nil {
		return storage.AppendResult{}, fmt.Errorf("kernel: encode transition: %w", err)
	}
	return controller.store.AppendEvent(ctx, storage.Event{
		EventID: transition.EventID, RunID: transition.RunID,
		EventType: transition.EventType, Epoch: transition.Epoch,
		Payload: payload, Artifacts: transition.Artifacts, CreatedAt: controller.now().UTC(),
	})
}
