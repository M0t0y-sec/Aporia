package contracts

import (
	"bytes"
	"encoding/json"
	"errors"
	"math"
)

// Usage mirrors common.schema.json. Missing counters must not silently become zeros.
type Usage struct {
	Input    int64 `json:"input_tokens"`
	Cached   int64 `json:"cached_input_tokens"`
	Uncached int64 `json:"uncached_input_tokens"`
	Output   int64 `json:"output_tokens"`
}

func (u *Usage) UnmarshalJSON(data []byte) error {
	var fields struct {
		Input    *int64 `json:"input_tokens"`
		Cached   *int64 `json:"cached_input_tokens"`
		Uncached *int64 `json:"uncached_input_tokens"`
		Output   *int64 `json:"output_tokens"`
	}
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if err := d.Decode(&fields); err != nil {
		return err
	}
	if fields.Input == nil || fields.Cached == nil || fields.Uncached == nil || fields.Output == nil {
		return errors.New("incomplete token ledger")
	}
	v := Usage{*fields.Input, *fields.Cached, *fields.Uncached, *fields.Output}
	if v.Input < 0 || v.Output < 0 || v.Uncached < 0 || v.Cached < 0 || v.Cached > v.Input || v.Input-v.Cached != v.Uncached {
		return errors.New("unbalanced token ledger")
	}
	*u = v
	return nil
}

func (u *Usage) Add(v Usage) error {
	if v.Input > math.MaxInt64-u.Input || v.Output > math.MaxInt64-u.Output {
		return errors.New("token total overflow")
	}
	u.Input += v.Input
	u.Output += v.Output
	u.Cached += v.Cached
	u.Uncached += v.Uncached
	return nil
}
