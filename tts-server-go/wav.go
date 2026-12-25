package main

import (
	"bytes"
	"encoding/binary"
)

// appendNormalized scales audio to full volume, as Piper does, and appends it
// to samples as 16-bit PCM.
func appendNormalized(samples []int16, audio []float32) []int16 {
	var peak float32
	for _, value := range audio {
		peak = max(peak, value, -value)
	}
	if peak < 1e-8 {
		peak = 1 // silence
	}
	for _, value := range audio {
		samples = append(samples, int16(value/peak*32767))
	}
	return samples
}

// encodeWAV wraps mono 16-bit samples in a WAV file.
func encodeWAV(samples []int16, sampleRate int) []byte {
	const headerSize, bytesPerSample = 44, 2
	size := len(samples) * bytesPerSample
	buffer := bytes.NewBuffer(make([]byte, 0, headerSize+size))
	write := func(values ...any) {
		for _, value := range values {
			binary.Write(buffer, binary.LittleEndian, value)
		}
	}
	buffer.WriteString("RIFF")
	write(uint32(headerSize - 8 + size))
	buffer.WriteString("WAVEfmt ")
	write(uint32(16), uint16(1), uint16(1), uint32(sampleRate),
		uint32(sampleRate*bytesPerSample), uint16(bytesPerSample), uint16(16))
	buffer.WriteString("data")
	write(uint32(size), samples)
	return buffer.Bytes()
}
