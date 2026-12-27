package main

import (
	"context"
	_ "embed"
	"encoding/binary"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strconv"
	"time"
)

const maxBody = 1 << 20

// sentencePause is the silence between sentences, in seconds at normal speed.
// Voices leave very different silences on their own, some shorter than the one
// at a comma, so what is missing is added.
const sentencePause = 0.6

// testPage lets a person try the voices from a browser.
//
//go:embed index.html
var testPage []byte

type synthesizer interface {
	info() voiceInfo
	sampleRate() int
	synthesize(ctx context.Context, text string, lengthScale float32) ([]int16, error)
}

type speechRequest struct {
	Text        string  `json:"text"`
	Voice       string  `json:"voice"`
	LengthScale float32 `json:"length_scale"` // 1 is normal speed, 0.5 twice as fast
}

type server[V synthesizer] struct {
	voices map[string]V
	// Each synthesis already uses every allowed CPU, so run one at a time.
	turn chan struct{}
}

func newHandler[V synthesizer](voices []V) http.Handler {
	s := server[V]{voices: make(map[string]V, len(voices)), turn: make(chan struct{}, 1)}
	infos := make([]voiceInfo, len(voices))
	for i, voice := range voices {
		infos[i] = voice.info()
		s.voices[infos[i].ID] = voice
	}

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
	mux.HandleFunc("GET /speech", s.stream)
	mux.HandleFunc("POST /synthesize", s.file)
	mux.HandleFunc("GET /v1/models", openAIModels)
	mux.HandleFunc("POST /v1/audio/speech", s.openAISpeech)
	return mux
}

// stream sends audio as it is generated. It is a GET request so that a browser
// can play it with nothing more than <audio src>.
func (s server[V]) stream(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	request := speechRequest{Text: query.Get("text"), Voice: query.Get("voice"), LengthScale: 1}
	if value := query.Get("length_scale"); value != "" {
		scale, err := strconv.ParseFloat(value, 32)
		if err != nil {
			http.Error(w, "length_scale must be a number", http.StatusBadRequest)
			return
		}
		request.LengthScale = float32(scale)
	}
	// The server's read timeout would otherwise cancel a long response.
	control := http.NewResponseController(w)
	control.SetReadDeadline(time.Time{})

	started := false
	err := s.generate(r.Context(), request, func(voice V, samples []int16) error {
		if !started {
			started = true
			w.Header().Set("Content-Type", "audio/wav")
			w.Header().Set("Cache-Control", "no-store")
			w.Write(wavHeader(voice.sampleRate(), unknownSize))
		}
		// Blocks while the client is paused, which also pauses the synthesis.
		if err := binary.Write(w, binary.LittleEndian, samples); err != nil {
			return err
		}
		return control.Flush()
	})
	if err != nil && started {
		panic(http.ErrAbortHandler) // too late for a status: break the connection
	}
	writeError(w, err)
}

// file sends a complete WAV file, once all of it is generated.
func (s server[V]) file(w http.ResponseWriter, r *http.Request) {
	request := speechRequest{LengthScale: 1}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody)).Decode(&request); err != nil {
		http.Error(w, "invalid JSON body: "+err.Error(), http.StatusBadRequest)
		return
	}
	writeError(w, s.sendWAV(w, r, request))
}

func (s server[V]) sendWAV(w http.ResponseWriter, r *http.Request, request speechRequest) error {
	var all []int16
	rate := 0
	err := s.generate(r.Context(), request, func(voice V, samples []int16) error {
		rate = voice.sampleRate()
		all = append(all, samples...)
		return nil
	})
	if err != nil {
		return err
	}
	w.Header().Set("Content-Type", "audio/wav")
	w.Write(wavHeader(rate, uint32(len(all)*bytesPerSample)))
	binary.Write(w, binary.LittleEndian, all)
	return nil
}

// invalidRequest is an error in what the client sent.
type invalidRequest string

func (e invalidRequest) Error() string { return string(e) }

func writeError(w http.ResponseWriter, err error) {
	var invalid invalidRequest
	switch {
	case err == nil:
	case errors.As(err, &invalid):
		http.Error(w, invalid.Error(), http.StatusBadRequest)
	default:
		http.Error(w, "synthesis failed", http.StatusInternalServerError)
	}
}

// generate passes the audio of each chunk of text to emit, in order.
func (s server[V]) generate(ctx context.Context, request speechRequest, emit func(V, []int16) error) error {
	voice, known := s.voices[request.Voice]
	chunks := splitText(request.Text)
	switch {
	case !known:
		return invalidRequest("unknown voice, see GET /voices")
	case len(chunks) == 0:
		return invalidRequest("text is required")
	case !(request.LengthScale >= 0.1 && request.LengthScale <= 10): // also rejects NaN
		return invalidRequest("length_scale must be between 0.1 and 10")
	}

	start := time.Now()
	var first time.Duration
	pause := int(sentencePause * request.LengthScale * float32(voice.sampleRate()))
	quietEnd := 0 // silence at the end of the previous chunk
	for i, chunk := range chunks {
		samples, err := s.synthesize(ctx, voice, chunk.text, request.LengthScale)
		if err != nil {
			if ctx.Err() == nil { // else the client left
				log.Printf("%s: chunk %d of %d: %v", request.Voice, i+1, len(chunks), err)
			}
			return err
		}
		if i == 0 {
			first = time.Since(start)
		}
		quietStart, end := silence(samples)
		if i > 0 && chunks[i-1].endSentence {
			missing := max(0, pause-quietEnd-quietStart)
			samples = append(make([]int16, missing), samples...)
		}
		quietEnd = end
		if err := emit(voice, samples); err != nil {
			return err
		}
	}
	log.Printf("%s: %d chunks, first in %s, all in %s", request.Voice, len(chunks),
		first.Round(time.Millisecond), time.Since(start).Round(time.Millisecond))
	return nil
}

// synthesize waits for its turn for every chunk, so that a long text does not
// keep other clients waiting until it ends.
func (s server[V]) synthesize(ctx context.Context, voice V, text string, lengthScale float32) ([]int16, error) {
	select {
	case s.turn <- struct{}{}:
		defer func() { <-s.turn }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	return voice.synthesize(ctx, text, lengthScale)
}

func writeJSON(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(value)
}
