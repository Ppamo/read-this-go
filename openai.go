package main

import (
	"encoding/json"
	"errors"
	"net/http"
)

// This is the part of OpenAI's speech API that LiteLLM uses, so that it can
// offer the voices as one more model.

// openAIModel is the only model there is. Requests may name any other.
const openAIModel = "piper"

type openAIRequest struct {
	Input          string  `json:"input"`
	Voice          string  `json:"voice"`
	ResponseFormat string  `json:"response_format"`
	Speed          float32 `json:"speed"` // 2 is twice as fast
}

func openAIModels(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, map[string]any{
		"object": "list",
		"data": []map[string]any{
			{"id": openAIModel, "object": "model", "created": 0, "owned_by": "read-this-go"},
		},
	})
}

func (s server[V]) openAISpeech(w http.ResponseWriter, r *http.Request) {
	body := openAIRequest{ResponseFormat: "mp3", Speed: 1} // the defaults of OpenAI
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody)).Decode(&body); err != nil {
		writeOpenAIError(w, invalidRequest("invalid JSON body: "+err.Error()))
		return
	}
	if !(body.Speed >= 0.25 && body.Speed <= 4) {
		writeOpenAIError(w, invalidRequest("speed must be between 0.25 and 4"))
		return
	}
	request := speechRequest{Text: body.Input, Voice: body.Voice, LengthScale: 1 / body.Speed}
	switch body.ResponseFormat {
	case "mp3":
		writeOpenAIError(w, s.streamMP3(w, r, request))
	case "wav":
		writeOpenAIError(w, s.sendWAV(w, r, request))
	default:
		writeOpenAIError(w, invalidRequest("response_format must be mp3 or wav"))
	}
}

// streamMP3 sends audio as it is generated. It only returns the errors that
// happen before the first audio is sent.
func (s server[V]) streamMP3(w http.ResponseWriter, r *http.Request, request speechRequest) error {
	control := http.NewResponseController(w)
	var encoder *mp3Encoder
	defer func() {
		if encoder != nil {
			encoder.close()
		}
	}()
	started := false
	send := func(audio []byte, err error) error {
		if err != nil || len(audio) == 0 {
			return err
		}
		if !started {
			started = true
			w.Header().Set("Content-Type", "audio/mpeg")
		}
		if _, err := w.Write(audio); err != nil {
			return err
		}
		return control.Flush()
	}
	err := s.generate(r.Context(), request, func(voice V, samples []int16) error {
		if encoder == nil {
			var err error
			if encoder, err = newMP3Encoder(voice.sampleRate()); err != nil {
				return err
			}
		}
		return send(encoder.encode(samples))
	})
	if err == nil {
		err = send(encoder.flush())
	}
	if err != nil && started {
		panic(http.ErrAbortHandler) // too late for a status: break the connection
	}
	return err
}

func writeOpenAIError(w http.ResponseWriter, err error) {
	if err == nil {
		return
	}
	status, kind, message := http.StatusInternalServerError, "server_error", "synthesis failed"
	var invalid invalidRequest
	if errors.As(err, &invalid) {
		status, kind, message = http.StatusBadRequest, "invalid_request_error", invalid.Error()
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(map[string]any{
		"error": map[string]any{"message": message, "type": kind, "param": nil, "code": nil},
	})
}
