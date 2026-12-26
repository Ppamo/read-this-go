package main

import (
	"bytes"
	"encoding/binary"
)

const (
	bytesPerSample = 2
	// unknownSize marks a WAV that is sent while it is still being generated.
	unknownSize = 0xFFFFFFFF
)

// normalize scales audio to full volume, as Piper does, and converts it to
// 16-bit PCM.
func normalize(audio []float32) []int16 {
	var peak float32
	for _, value := range audio {
		peak = max(peak, value, -value)
	}
	if peak < 1e-8 {
		peak = 1 // silence
	}
	samples := make([]int16, len(audio))
	for i, value := range audio {
		samples[i] = int16(value / peak * 32767)
	}
	return samples
}

// silence returns how many samples at the start and at the end of the audio
// are too quiet to hear.
func silence(samples []int16) (start, end int) {
	const threshold = 650 // 2% of full volume
	quiet := func(sample int16) bool { return sample > -threshold && sample < threshold }
	for start < len(samples) && quiet(samples[start]) {
		start++
	}
	for end < len(samples) && quiet(samples[len(samples)-1-end]) {
		end++
	}
	return start, end
}

// wavHeader starts a WAV file of mono 16-bit samples. size is in bytes.
func wavHeader(sampleRate int, size uint32) []byte {
	riffSize := uint32(unknownSize)
	if size != unknownSize {
		riffSize = 36 + size
	}
	var buffer bytes.Buffer
	write := func(values ...any) {
		for _, value := range values {
			binary.Write(&buffer, binary.LittleEndian, value)
		}
	}
	buffer.WriteString("RIFF")
	write(riffSize)
	buffer.WriteString("WAVEfmt ")
	write(uint32(16), uint16(1), uint16(1), uint32(sampleRate),
		uint32(sampleRate*bytesPerSample), uint16(bytesPerSample), uint16(16))
	buffer.WriteString("data")
	write(size)
	return buffer.Bytes()
}
