package main

import (
	"fmt"
	"reflect"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestSplitText(t *testing.T) {
	for _, c := range []struct {
		text string
		want []string
	}{
		{"Hola. ¿Cómo estás? ¡Muy bien!", []string{"Hola.", "¿Cómo estás?", "¡Muy bien!"}},
		{"Pi is 3.14 today. Really.", []string{"Pi is 3.14 today.", "Really."}},
		{"«Ya voy.» Salió. (Fin.) Eso", []string{"«Ya voy.»", "Salió.", "(Fin.)", "Eso"}},
		{"Espera… Ya. —¿Sí? —dijo ella.", []string{"Espera…", "Ya.", "—¿Sí? —dijo ella."}},
		// Abbreviations
		{"El Dr. Pérez llegó. Adiós.", []string{"El Dr. Pérez llegó.", "Adiós."}},
		{"En EE. UU. hay más, etc. y sigue.", []string{"En EE. UU. hay más, etc. y sigue."}},
		{"Mr. J. Smith left. Bye.", []string{"Mr. J. Smith left.", "Bye."}},
		// Line breaks end a sentence unless the line was wrapped
		{"A title\nThe text was\nwrapped\nhere.", []string{"A title", "The text was wrapped here."}},
		{"one\n\ntwo\r\n\r\nthree", []string{"one", "two", "three"}},
		// Nothing to say
		{" \n --- \n*** ", nil},
		{"", nil},
	} {
		if got := splitText(c.text); !reflect.DeepEqual(got, c.want) {
			t.Errorf("splitText(%q) = %q, want %q", c.text, got, c.want)
		}
	}
}

func TestSplitTextCutsLongSentences(t *testing.T) {
	words := make([]string, 200)
	for i := range words {
		words[i] = fmt.Sprintf("niño%d", i)
		if i%9 == 0 {
			words[i] += ","
		}
	}
	text := strings.Join(words, " ") + "."
	chunks := splitText(text)
	if got := strings.Join(chunks, " "); got != text {
		t.Errorf("words were lost: %q", got)
	}
	if n := utf8.RuneCountInString(chunks[0]); n > firstChunk {
		t.Errorf("first chunk has %d characters", n)
	}
	for _, chunk := range chunks {
		if utf8.RuneCountInString(chunk) > maxChunk {
			t.Errorf("chunk is too long: %q", chunk)
		}
	}

	unbroken := strings.Repeat("ñ", 1000)
	if got := strings.Join(splitText(unbroken), ""); got != unbroken {
		t.Errorf("unbroken text became %q", got)
	}
}
