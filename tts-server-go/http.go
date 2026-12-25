package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"log"
	"net/http"
	"strings"
	"time"
)

const maxBody = 1 << 20

// testPage lets a person try the voices from a browser.
//
//go:embed index.html
var testPage []byte

type synthesizer interface {
	info() voiceInfo
	synthesize(ctx context.Context, text string, lengthScale float32) ([]byte, error)
}

type synthesizeRequest struct {
	Text        string  `json:"text"`
	Voice       string  `json:"voice"`
	LengthScale float32 `json:"length_scale"` // 1 is normal speed, 0.5 twice as fast
}

func newHandler[V synthesizer](voices []V) http.Handler {
	infos := make([]voiceInfo, len(voices))
	byID := make(map[string]V, len(voices))
	for i, voice := range voices {
		infos[i] = voice.info()
		byID[infos[i].ID] = voice
	}
	// Each synthesis already uses every allowed CPU, so run one at a time.
	turn := make(chan struct{}, 1)

	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write(testPage)
	})
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]string{"status": "healthy"})
	})
	mux.HandleFunc("GET /voices", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, infos)
	})
	mux.HandleFunc("POST /synthesize", func(w http.ResponseWriter, r *http.Request) {
		request := synthesizeRequest{LengthScale: 1}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody)).Decode(&request); err != nil {
			http.Error(w, "invalid JSON body: "+err.Error(), http.StatusBadRequest)
			return
		}
		voice, ok := byID[request.Voice]
		switch {
		case !ok:
			http.Error(w, "unknown voice, see GET /voices", http.StatusBadRequest)
			return
		case strings.TrimSpace(request.Text) == "":
			http.Error(w, "text is required", http.StatusBadRequest)
			return
		case request.LengthScale < 0.1 || request.LengthScale > 10:
			http.Error(w, "length_scale must be between 0.1 and 10", http.StatusBadRequest)
			return
		}

		select {
		case turn <- struct{}{}:
			defer func() { <-turn }()
		case <-r.Context().Done():
			return // the client gave up while waiting
		}
		start := time.Now()
		audio, err := voice.synthesize(r.Context(), request.Text, request.LengthScale)
		if r.Context().Err() != nil {
			return
		}
		if err != nil {
			log.Printf("synthesize %s: %v", request.Voice, err)
			http.Error(w, "synthesis failed", http.StatusInternalServerError)
			return
		}
		log.Printf("synthesize %s: %d characters in %s", request.Voice, len([]rune(request.Text)), time.Since(start).Round(time.Millisecond))
		w.Header().Set("Content-Type", "audio/wav")
		w.Write(audio)
	})
	return mux
}

func writeJSON(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(value)
}
