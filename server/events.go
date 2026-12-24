package main

import (
	"encoding/json"
	"net/http"
	"sync"
	"time"
)

type Event struct {
	Type    string `json:"type"`
	Entity  string `json:"entity,omitempty"`
	BoardID int64  `json:"board_id"`
	ListID  *int64 `json:"list_id,omitempty"`
	Payload any    `json:"payload,omitempty"`
}

type EventBus struct {
	mu   sync.RWMutex
	subs map[int64]map[chan []byte]struct{}
	// Catalog subscribers receive internal board IDs only; the HTTP handler
	// checks the current user's ACL before emitting a generic invalidation.
	catalog map[chan int64]struct{}
}

func NewEventBus() *EventBus {
	return &EventBus{subs: make(map[int64]map[chan []byte]struct{}), catalog: make(map[chan int64]struct{})}
}

func (b *EventBus) Subscribe(boardID int64) (ch chan []byte, cancel func()) {
	ch = make(chan []byte, 16)
	b.mu.Lock()
	if b.subs[boardID] == nil {
		b.subs[boardID] = make(map[chan []byte]struct{})
	}
	b.subs[boardID][ch] = struct{}{}
	b.mu.Unlock()
	return ch, func() {
		b.mu.Lock()
		if subs, ok := b.subs[boardID]; ok {
			delete(subs, ch)
			if len(subs) == 0 {
				delete(b.subs, boardID)
			}
		}
		b.mu.Unlock()
		close(ch)
	}
}

func (b *EventBus) Publish(ev Event) {
	data, _ := json.Marshal(ev)
	b.mu.Lock()
	subs := b.subs[ev.BoardID]
	for ch := range subs {
		select {
		case ch <- data:
		default: /* drop if slow */
		}
	}
	if ev.Type == "board.updated" || ev.Type == "board.moved" {
		for ch := range b.catalog {
			select {
			case ch <- ev.BoardID:
			default:
				// Never leave a slow sidebar silently stale. Reconnecting
				// clients fetch the current catalog rather than replay events.
				delete(b.catalog, ch)
				close(ch)
			}
		}
	}
	b.mu.Unlock()
}

func (b *EventBus) SubscribeCatalog() (chan int64, func()) {
	ch := make(chan int64, 16)
	b.mu.Lock()
	b.catalog[ch] = struct{}{}
	b.mu.Unlock()
	return ch, func() {
		b.mu.Lock()
		if _, ok := b.catalog[ch]; ok {
			delete(b.catalog, ch)
			close(ch)
		}
		b.mu.Unlock()
	}
}

// Serve a single SSE connection for the given board.
func (b *EventBus) ServeSSE(w http.ResponseWriter, r *http.Request, boardID int64, authorized func() bool) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	rc := http.NewResponseController(w)
	send := func(data []byte) bool {
		_ = rc.SetWriteDeadline(time.Now().Add(10 * time.Second))
		if _, err := w.Write(data); err != nil || rc.Flush() != nil {
			return false
		}
		_ = rc.SetWriteDeadline(time.Time{})
		return true
	}
	ch, cancel := b.Subscribe(boardID)
	defer cancel()
	if !authorized() || !send([]byte(": connected\n\n")) {
		return
	}
	ticker := time.NewTicker(25 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-ticker.C:
			if !authorized() || !send([]byte(": ping\n\n")) {
				return
			}
		case msg, ok := <-ch:
			// The connection's original authorization may have expired or
			// been revoked. Never deliver an event using stale ACL state.
			if !ok || !authorized() {
				return
			}
			data := append([]byte("data: "), msg...)
			data = append(data, '\n', '\n')
			if !send(data) {
				return
			}
		}
	}
}
