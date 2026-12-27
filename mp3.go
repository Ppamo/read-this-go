package main

/*
#cgo LDFLAGS: -lmp3lame -lm
#include <lame/lame.h>
*/
import "C"

import (
	"errors"
	"fmt"
	"unsafe"
)

// mp3Bitrate is in kbit/s: plenty for one voice at the rates of Piper.
const mp3Bitrate = 64

// mp3Encoder turns mono 16-bit samples into MP3, a piece at a time.
type mp3Encoder struct{ lame *C.lame_global_flags }

// newMP3Encoder returns an encoder that must be closed after use.
func newMP3Encoder(sampleRate int) (*mp3Encoder, error) {
	lame := C.lame_init()
	if lame == nil {
		return nil, errors.New("cannot initialize LAME")
	}
	C.lame_set_num_channels(lame, 1)
	C.lame_set_mode(lame, C.MONO)
	C.lame_set_in_samplerate(lame, C.int(sampleRate))
	C.lame_set_out_samplerate(lame, C.int(sampleRate))
	C.lame_set_brate(lame, mp3Bitrate)
	// That tag goes at the start but is only known at the end, too late here.
	C.lame_set_bWriteVbrTag(lame, 0)
	if code := C.lame_init_params(lame); code < 0 {
		C.lame_close(lame)
		return nil, fmt.Errorf("LAME does not accept %d Hz: error %d", sampleRate, code)
	}
	return &mp3Encoder{lame}, nil
}

// encode returns the MP3 frames that are complete. The rest of the samples
// wait for the next call, or for flush.
func (e *mp3Encoder) encode(samples []int16) ([]byte, error) {
	if len(samples) == 0 {
		return nil, nil
	}
	buffer := make([]byte, len(samples)*5/4+7200) // the worst case, from lame.h
	size := C.lame_encode_buffer(e.lame, (*C.short)(unsafe.Pointer(&samples[0])), nil, C.int(len(samples)),
		(*C.uchar)(unsafe.Pointer(&buffer[0])), C.int(len(buffer)))
	return encoded(buffer, size)
}

// flush returns the last frames.
func (e *mp3Encoder) flush() ([]byte, error) {
	buffer := make([]byte, 7200)
	size := C.lame_encode_flush(e.lame, (*C.uchar)(unsafe.Pointer(&buffer[0])), C.int(len(buffer)))
	return encoded(buffer, size)
}

func (e *mp3Encoder) close() { C.lame_close(e.lame) }

func encoded(buffer []byte, size C.int) ([]byte, error) {
	if size < 0 {
		return nil, fmt.Errorf("MP3 encoding failed: error %d", size)
	}
	return buffer[:size], nil
}
