package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	ort "github.com/yalue/onnxruntime_go"
)

// voiceInfo is the public description of a voice, returned by GET /voices.
type voiceInfo struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	Language     string `json:"language"` // BCP 47 tag, such as "es-MX"
	LanguageName string `json:"language_name"`
	Country      string `json:"country"`
	Quality      string `json:"quality"`
}

// voiceConfig is the part of Piper's .onnx.json file that synthesis needs.
type voiceConfig struct {
	Dataset string `json:"dataset"`
	Audio   struct {
		SampleRate int    `json:"sample_rate"`
		Quality    string `json:"quality"`
	} `json:"audio"`
	Espeak struct {
		Voice string `json:"voice"`
	} `json:"espeak"`
	Language struct {
		Code    string `json:"code"`
		Name    string `json:"name_english"`
		Country string `json:"country_english"`
	} `json:"language"`
	Inference struct {
		NoiseScale  float32 `json:"noise_scale"`
		LengthScale float32 `json:"length_scale"`
		NoiseW      float32 `json:"noise_w"`
	} `json:"inference"`
	PhonemeType    string             `json:"phoneme_type"`
	PhonemeIDs     map[string][]int64 `json:"phoneme_id_map"`
	VowelClusters  [][]string         `json:"vowel_clusters"`
	NumSpeakers    int                `json:"num_speakers"`
	DefaultSpeaker int64              `json:"default_speaker_id"`
}

type voice struct {
	voiceInfo
	config  voiceConfig
	session *ort.DynamicAdvancedSession
}

func initONNX(library string) error {
	ort.SetSharedLibraryPath(library)
	return ort.InitializeEnvironment()
}

// loadVoices loads every model in dir, so adding a voice needs no code change.
func loadVoices(dir string, threads int) ([]*voice, error) {
	models, err := filepath.Glob(filepath.Join(dir, "*.onnx"))
	if err != nil {
		return nil, err
	}
	if len(models) == 0 {
		return nil, fmt.Errorf("no voices found in %s", dir)
	}
	voices := make([]*voice, len(models))
	for i, model := range models {
		if voices[i], err = loadVoice(model, threads); err != nil {
			return nil, fmt.Errorf("%s: %w", filepath.Base(model), err)
		}
	}
	return voices, nil
}

func loadConfig(path string) (config voiceConfig, err error) {
	config.Inference.NoiseScale = 0.667
	config.Inference.LengthScale = 1
	config.Inference.NoiseW = 0.8
	data, err := os.ReadFile(path)
	if err != nil {
		return config, err
	}
	if err := json.Unmarshal(data, &config); err != nil {
		return config, err
	}
	if config.PhonemeType != "" && config.PhonemeType != "espeak" {
		return config, fmt.Errorf("phoneme type %q is not supported", config.PhonemeType)
	}
	return config, nil
}

func loadVoice(model string, threads int) (*voice, error) {
	config, err := loadConfig(model + ".json")
	if err != nil {
		return nil, err
	}
	options, err := ort.NewSessionOptions()
	if err != nil {
		return nil, err
	}
	defer options.Destroy()
	// Input sizes vary with every sentence, which makes the memory arena keep
	// growing, past 1 GB with two voices.
	err = firstError(
		options.SetCpuMemArena(false),
		options.SetMemPattern(false),
		options.SetIntraOpNumThreads(threads),
	)
	if err != nil {
		return nil, err
	}

	inputs := []string{"input", "input_lengths", "scales"}
	if config.NumSpeakers > 1 {
		inputs = append(inputs, "sid")
	}
	session, err := ort.NewDynamicAdvancedSession(model, inputs, []string{"output"}, options)
	if err != nil {
		return nil, err
	}
	return &voice{
		voiceInfo: voiceInfo{
			ID:           strings.TrimSuffix(filepath.Base(model), ".onnx"),
			Name:         config.Dataset,
			Language:     strings.ReplaceAll(config.Language.Code, "_", "-"),
			LanguageName: config.Language.Name,
			Country:      config.Language.Country,
			Quality:      config.Audio.Quality,
		},
		config:  config,
		session: session,
	}, nil
}

func (v *voice) info() voiceInfo { return v.voiceInfo }

func (v *voice) sampleRate() int { return v.config.Audio.SampleRate }

// synthesize returns 16-bit samples. It stops between sentences if ctx is canceled.
func (v *voice) synthesize(ctx context.Context, text string, lengthScale float32) ([]int16, error) {
	sentences, err := v.config.phonemeIDs(text)
	if err != nil {
		return nil, err
	}
	var samples []int16
	for _, ids := range sentences {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		audio, err := v.infer(ids, lengthScale)
		if err != nil {
			return nil, err
		}
		samples = append(samples, audio...)
	}
	return samples, nil
}

// infer returns the audio of one sentence.
func (v *voice) infer(ids []int64, lengthScale float32) ([]int16, error) {
	input, err := ort.NewTensor(ort.NewShape(1, int64(len(ids))), ids)
	if err != nil {
		return nil, err
	}
	defer input.Destroy()
	lengths, err := ort.NewTensor(ort.NewShape(1), []int64{int64(len(ids))})
	if err != nil {
		return nil, err
	}
	defer lengths.Destroy()
	inference := v.config.Inference
	scales, err := ort.NewTensor(ort.NewShape(3), []float32{
		inference.NoiseScale, inference.LengthScale * lengthScale, inference.NoiseW,
	})
	if err != nil {
		return nil, err
	}
	defer scales.Destroy()

	inputs := []ort.Value{input, lengths, scales}
	if v.config.NumSpeakers > 1 {
		speaker, err := ort.NewTensor(ort.NewShape(1), []int64{v.config.DefaultSpeaker})
		if err != nil {
			return nil, err
		}
		defer speaker.Destroy()
		inputs = append(inputs, speaker)
	}

	outputs := []ort.Value{nil} // allocated by ONNX Runtime: the length is not known yet
	if err := v.session.Run(inputs, outputs); err != nil {
		return nil, err
	}
	defer outputs[0].Destroy()
	audio, ok := outputs[0].(*ort.Tensor[float32])
	if !ok {
		return nil, fmt.Errorf("unexpected output type %T", outputs[0])
	}
	return normalize(audio.GetData()), nil
}

func firstError(errs ...error) error {
	for _, err := range errs {
		if err != nil {
			return err
		}
	}
	return nil
}
