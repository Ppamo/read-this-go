package main

/*
#cgo LDFLAGS: -lespeak-ng -lucd -lm
#include <stdlib.h>
#include <espeak-ng/speak_lib.h>

static const char *next_clause(const char **text, int *terminator) {
	return espeak_TextToPhonemesWithTerminator((const void **)text, espeakCHARS_AUTO, espeakPHONEMES_IPA, terminator);
}
*/
import "C"

import (
	"fmt"
	"regexp"
	"strings"
	"sync"
	"unsafe"

	"golang.org/x/text/unicode/norm"
)

// Clause types from espeak-ng's internal translate.h.
const (
	terminatorMask = 0x000FFFFF
	sentenceEnd    = 0x00080000
)

var punctuation = map[C.int]string{
	0x80000 | 40:          ".",
	0x80000 | 0x2000 | 40: "?",
	0x80000 | 0x3000 | 45: "!",
	0x40000 | 0x1000 | 20: ",",
	0x40000 | 30:          ":",
	0x40000 | 0x1000 | 30: ";",
}

// languageSwitch matches the markers espeak-ng puts around foreign words: "(en)".
var languageSwitch = regexp.MustCompile(`\([^)]+\)`)

// espeak-ng keeps the current voice in global state.
var espeakLock sync.Mutex

func initEspeak(dataDir string) error {
	path := C.CString(dataDir)
	defer C.free(unsafe.Pointer(path))
	if C.espeak_Initialize(C.AUDIO_OUTPUT_SYNCHRONOUS, 0, path, 0) < 0 {
		return fmt.Errorf("cannot initialize espeak-ng from %s", dataDir)
	}
	return nil
}

// phonemize converts text to IPA, one string per sentence. It must match
// Piper's own phonemizer, because voices are trained on that output.
func phonemize(espeakVoice, text string) ([]string, error) {
	espeakLock.Lock()
	defer espeakLock.Unlock()

	name := C.CString(espeakVoice)
	defer C.free(unsafe.Pointer(name))
	if C.espeak_SetVoiceByName(name) != C.EE_OK {
		return nil, fmt.Errorf("espeak-ng has no voice %q", espeakVoice)
	}

	// C strings end at the first NUL.
	input := C.CString(strings.ReplaceAll(text, "\x00", " "))
	defer C.free(unsafe.Pointer(input))

	var sentences []string
	var sentence strings.Builder
	for next := input; next != nil; {
		var terminator C.int
		clause := C.GoString(C.next_clause(&next, &terminator))
		terminator &= terminatorMask
		sentence.WriteString(languageSwitch.ReplaceAllString(clause, ""))
		sentence.WriteString(punctuation[terminator])
		if terminator&sentenceEnd == 0 {
			sentence.WriteByte(' ')
			continue
		}
		sentences = append(sentences, norm.NFD.String(sentence.String()))
		sentence.Reset()
	}
	if sentence.Len() > 0 {
		sentences = append(sentences, norm.NFD.String(sentence.String()))
	}
	return sentences, nil
}

// phonemeIDs converts text to model input, one slice per sentence.
func (c *voiceConfig) phonemeIDs(text string) ([][]int64, error) {
	sentences, err := phonemize(c.Espeak.Voice, text)
	if err != nil {
		return nil, err
	}
	var result [][]int64
	for _, sentence := range sentences {
		if sentence != "" {
			result = append(result, c.encode(sentence))
		}
	}
	return result, nil
}

func (c *voiceConfig) encode(sentence string) []int64 {
	pad := c.PhonemeIDs["_"]
	ids := append([]int64{}, c.PhonemeIDs["^"]...)
	ids = append(ids, pad...)
	for sentence != "" {
		phoneme := c.nextPhoneme(sentence)
		sentence = sentence[len(phoneme):]
		if known, ok := c.PhonemeIDs[phoneme]; ok {
			ids = append(ids, known...)
			ids = append(ids, pad...)
		}
	}
	return append(ids, c.PhonemeIDs["$"]...)
}

// nextPhoneme returns the longest vowel cluster at the start of text, or else
// its first character.
func (c *voiceConfig) nextPhoneme(text string) string {
	longest := ""
	for _, parts := range c.VowelClusters {
		cluster := strings.Join(parts, "")
		if len(cluster) > len(longest) && strings.HasPrefix(text, cluster) {
			longest = cluster
		}
	}
	if longest != "" {
		return longest
	}
	for i := range text {
		if i > 0 {
			return text[:i]
		}
	}
	return text
}
