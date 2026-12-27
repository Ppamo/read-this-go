package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"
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
	samples := normalize([]float32{0, 0.25, -0.5})
	if want := []int16{0, 16383, -32767}; !reflect.DeepEqual(samples, want) {
		t.Errorf("samples = %v, want %v", samples, want)
	}
	if got := normalize([]float32{0, 0}); !reflect.DeepEqual(got, []int16{0, 0}) {
		t.Errorf("silence = %v", got)
	}
	for size, riff := range map[uint32]uint32{6: 42, unknownSize: unknownSize} {
		h := wavHeader(22050, size)
		number := func(at int) uint32 { return binary.LittleEndian.Uint32(h[at:]) }
		if len(h) != 44 || string(h[:4]) != "RIFF" || string(h[36:40]) != "data" ||
			number(4) != riff || number(24) != 22050 || number(40) != size {
			t.Errorf("bad header for %d bytes: %q", size, h)
		}
	}
}

// fakeVoice returns one loud sample per byte of text. If gate is set, every
// synthesis waits for a value from it.
type fakeVoice struct{ gate chan struct{} }

func (fakeVoice) info() voiceInfo { return voiceInfo{ID: "fake", Language: "en-US"} }
func (fakeVoice) sampleRate() int { return 22050 }
func (v fakeVoice) synthesize(ctx context.Context, text string, _ float32) ([]int16, error) {
	if v.gate != nil {
		select {
		case <-v.gate:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	if strings.Contains(text, "fail") {
		return nil, errors.New("failed")
	}
	samples := make([]int16, len(text))
	for i := range samples {
		samples[i] = 1000
	}
	return samples, nil
}

func TestSentencePause(t *testing.T) {
	s := server[fakeVoice]{voices: map[string]fakeVoice{"fake": {}}, turn: make(chan struct{}, 1)}
	request := speechRequest{Text: "One. Two, " + strings.Repeat("word ", 30) + "end.", Voice: "fake", LengthScale: 0.5}
	var added []int
	err := s.generate(context.Background(), request, func(_ fakeVoice, samples []int16) error {
		start, _ := silence(samples)
		added = append(added, start)
		return nil
	})
	// A pause after "One.", shorter at double speed, but none inside the long sentence.
	if want := []int{0, 6615, 0}; err != nil || !reflect.DeepEqual(added, want) {
		t.Errorf("silence before each chunk = %v, %v; want %v", added, err, want)
	}
	if start, end := silence([]int16{0, -5, 700, 0, -700, 3}); start != 2 || end != 1 {
		t.Errorf("silence = %d, %d", start, end)
	}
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
		{"POST", "/synthesize", `{"text":"hi","voice":"fake"}`, http.StatusOK, "data\x04\x00\x00\x00\xe8\x03"},
		{"POST", "/synthesize", `{"text":"hi","voice":"other"}`, http.StatusBadRequest, "unknown voice"},
		{"POST", "/synthesize", `{"text":" ","voice":"fake"}`, http.StatusBadRequest, "text is required"},
		{"POST", "/synthesize", `{"text":"hi","voice":"fake","length_scale":0}`, http.StatusBadRequest, "length_scale"},
		{"POST", "/synthesize", `{"text":"One. This will fail.","voice":"fake"}`, http.StatusInternalServerError, "synthesis failed"},
		{"POST", "/synthesize", `nope`, http.StatusBadRequest, "invalid JSON"},
		{"GET", "/synthesize", "", http.StatusMethodNotAllowed, ""},
		{"GET", "/speech?voice=fake&text=hi", "", http.StatusOK, "data\xff\xff\xff\xff\xe8\x03\xe8\x03"},
		{"GET", "/speech?voice=other&text=hi", "", http.StatusBadRequest, "unknown voice"},
		{"GET", "/speech?voice=fake", "", http.StatusBadRequest, "text is required"},
		{"GET", "/speech?voice=fake&text=hi&length_scale=x", "", http.StatusBadRequest, "length_scale"},
		{"GET", "/speech?voice=fake&text=hi&length_scale=NaN", "", http.StatusBadRequest, "length_scale"},
		{"GET", "/speech?voice=fake&text=fail", "", http.StatusInternalServerError, "synthesis failed"},
		{"GET", "/v1/models", "", http.StatusOK, `"id":"piper"`},
		{"POST", "/v1/audio/speech", `{"model":"piper","input":"hi","voice":"fake","response_format":"wav"}`, http.StatusOK, "data\x04\x00\x00\x00\xe8\x03"},
		{"POST", "/v1/audio/speech", `{"input":"hi","voice":"alloy"}`, http.StatusBadRequest, `{"error":{"code":null,"message":"unknown voice`},
		{"POST", "/v1/audio/speech", `{"input":"","voice":"fake"}`, http.StatusBadRequest, "text is required"},
		{"POST", "/v1/audio/speech", `{"input":"hi","voice":"fake","response_format":"opus"}`, http.StatusBadRequest, "must be mp3 or wav"},
		{"POST", "/v1/audio/speech", `{"input":"hi","voice":"fake","speed":0}`, http.StatusBadRequest, "speed must be"},
		{"POST", "/v1/audio/speech", `{"input":"fail","voice":"fake"}`, http.StatusInternalServerError, `"type":"server_error"`},
		{"POST", "/v1/audio/speech", `nope`, http.StatusBadRequest, `"type":"invalid_request_error"`},
	} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(c.method, c.path, strings.NewReader(c.body)))
		if w.Code != c.status || !strings.Contains(w.Body.String(), c.contains) {
			t.Errorf("%s %s %s = %d %q", c.method, c.path, c.body, w.Code, w.Body)
		}
	}
}

func TestStreamSendsAudioWhileGenerating(t *testing.T) {
	gate := make(chan struct{})
	server := httptest.NewUnstartedServer(newHandler([]fakeVoice{{gate}}))
	server.Config.ReadTimeout = 50 * time.Millisecond
	server.Start()
	defer server.Close()

	go func() { gate <- struct{}{} }()
	response, err := http.Get(server.URL + "/speech?voice=fake&text=One.+Two.+Three.")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	first := make([]byte, 44+len("One.")*bytesPerSample)
	if _, err := io.ReadFull(response.Body, first); err != nil {
		t.Fatal(err)
	}
	// "One." has arrived and the rest is not generated yet. The response must
	// also outlive the server's read timeout.
	time.Sleep(150 * time.Millisecond)
	go func() { gate <- struct{}{}; gate <- struct{}{} }()
	rest, err := io.ReadAll(response.Body)
	pauses := 2 * 13230 // 0.6 s each at 22050 Hz
	if want := (len("Two.Three.") + pauses) * bytesPerSample; err != nil || len(rest) != want {
		t.Errorf("rest = %d bytes, %v; want %d", len(rest), err, want)
	}
}

func TestStreamBreaksIfAChunkFails(t *testing.T) {
	server := httptest.NewServer(newHandler([]fakeVoice{{}}))
	defer server.Close()
	response, err := http.Get(server.URL + "/speech?voice=fake&text=One.+This+will+fail.")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if _, err := io.ReadAll(response.Body); err == nil {
		t.Error("a truncated stream looks complete")
	}
}

// frames returns how many MP3 frames there are, or fails if anything else is.
func frames(t *testing.T, audio []byte) int {
	t.Helper()
	count := 0
	for ; len(audio) > 0; count++ {
		// MPEG-2 layer III, 64 kbit/s, 22050 Hz, mono.
		if len(audio) < 4 || audio[0] != 0xFF || audio[1]&0xFE != 0xF2 || audio[2]&0xFC != 0x80 || audio[3]>>6 != 3 {
			t.Fatalf("frame %d is not valid: % x", count, audio[:min(4, len(audio))])
		}
		size := 72*mp3Bitrate*1000/22050 + int(audio[2]>>1&1)
		if len(audio) < size {
			t.Fatalf("frame %d is cut", count)
		}
		audio = audio[size:]
	}
	return count
}

func TestOpenAISpeechIsMP3ByDefault(t *testing.T) {
	handler := newHandler([]fakeVoice{{}})
	for _, format := range []string{"", `,"response_format":null,"speed":null`, `,"response_format":"mp3"`} {
		w := httptest.NewRecorder()
		body := `{"model":"any","input":"One. Two.","voice":"fake"` + format + `}`
		handler.ServeHTTP(w, httptest.NewRequest("POST", "/v1/audio/speech", strings.NewReader(body)))
		if w.Code != http.StatusOK || w.Header().Get("Content-Type") != "audio/mpeg" {
			t.Fatalf("%s = %d %s", body, w.Code, w.Header())
		}
		// The pause of 0.6 s takes 23 frames of 576 samples. LAME adds a few.
		if got := frames(t, w.Body.Bytes()); got < 23 || got > 28 {
			t.Errorf("%s = %d frames", body, got)
		}
	}
}

func TestOpenAISpeechSpeed(t *testing.T) {
	handler := newHandler([]fakeVoice{{}})
	w := httptest.NewRecorder()
	body := `{"input":"One. Two.","voice":"fake","speed":2,"response_format":"wav"}`
	handler.ServeHTTP(w, httptest.NewRequest("POST", "/v1/audio/speech", strings.NewReader(body)))
	// At double speed, the pause lasts 0.3 s.
	if want := 44 + (len("One.Two.")+6615)*bytesPerSample; w.Body.Len() != want {
		t.Errorf("%d bytes, want %d", w.Body.Len(), want)
	}
}

func TestOpenAISpeechBreaksIfAChunkFails(t *testing.T) {
	server := httptest.NewServer(newHandler([]fakeVoice{{}}))
	defer server.Close()
	// The first sentence is long enough for LAME to return some frames.
	body := `{"input":"` + strings.Repeat("word ", 2000) + `. This will fail.","voice":"fake"}`
	response, err := http.Post(server.URL+"/v1/audio/speech", "application/json", strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if _, err := io.ReadAll(response.Body); err == nil {
		t.Error("truncated audio looks complete")
	}
}
