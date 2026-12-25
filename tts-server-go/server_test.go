package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"testing"
)

// The expected IDs were generated with piper-tts 1.9.2 (Python). They must
// match exactly for a voice to be pronounced the way it was trained.
func TestPhonemeIDsMatchPiper(t *testing.T) {
	if err := initEspeak(espeakData); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile("testdata/phoneme_ids.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Voice, Text string
		IDs         [][]int64
	}
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases {
		config, err := loadConfig(voicesDir + "/" + c.Voice + ".onnx.json")
		if err != nil {
			t.Fatal(err)
		}
		got, err := config.phonemeIDs(c.Text)
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(got, c.IDs) {
			t.Errorf("%s %q:\n got %v\nwant %v", c.Voice, c.Text, got, c.IDs)
		}
	}
}

func TestWAV(t *testing.T) {
	samples := appendNormalized(nil, []float32{0, 0.25, -0.5})
	if want := []int16{0, 16383, -32767}; !reflect.DeepEqual(samples, want) {
		t.Errorf("samples = %v, want %v", samples, want)
	}
	if got := appendNormalized(nil, []float32{0, 0}); !reflect.DeepEqual(got, []int16{0, 0}) {
		t.Errorf("silence = %v", got)
	}
	wav := encodeWAV(samples, 22050)
	if len(wav) != 50 || string(wav[:4]) != "RIFF" || string(wav[36:40]) != "data" {
		t.Errorf("bad WAV: %q", wav)
	}
	if rate := binary.LittleEndian.Uint32(wav[24:]); rate != 22050 {
		t.Errorf("sample rate = %d", rate)
	}
}

type fakeVoice struct{}

func (fakeVoice) info() voiceInfo { return voiceInfo{ID: "fake", Language: "en-US"} }
func (fakeVoice) synthesize(_ context.Context, text string, scale float32) ([]byte, error) {
	return []byte(text), nil
}

func TestHTTP(t *testing.T) {
	handler := newHandler([]fakeVoice{{}})
	for _, c := range []struct {
		method, path, body string
		status             int
		contains           string
	}{
		{"GET", "/", "", http.StatusOK, "<title>TTS voice test"},
		{"GET", "/other", "", http.StatusNotFound, ""},
		{"GET", "/health", "", http.StatusOK, "healthy"},
		{"GET", "/voices", "", http.StatusOK, `[{"id":"fake"`},
		{"POST", "/synthesize", `{"text":"hi","voice":"fake"}`, http.StatusOK, "hi"},
		{"POST", "/synthesize", `{"text":"hi","voice":"other"}`, http.StatusBadRequest, "unknown voice"},
		{"POST", "/synthesize", `{"text":" ","voice":"fake"}`, http.StatusBadRequest, "text is required"},
		{"POST", "/synthesize", `{"text":"hi","voice":"fake","length_scale":0}`, http.StatusBadRequest, "length_scale"},
		{"POST", "/synthesize", `nope`, http.StatusBadRequest, "invalid JSON"},
		{"GET", "/synthesize", "", http.StatusMethodNotAllowed, ""},
	} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(c.method, c.path, strings.NewReader(c.body)))
		if w.Code != c.status || !strings.Contains(w.Body.String(), c.contains) {
			t.Errorf("%s %s %s = %d %q", c.method, c.path, c.body, w.Code, w.Body)
		}
	}
}
