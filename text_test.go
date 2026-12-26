package main

import (
	"fmt"
	"reflect"
	"strings"
	"testing"
	"unicode/utf8"
)

func texts(chunks []chunk) []string {
	var result []string
	for _, chunk := range chunks {
		result = append(result, chunk.text)
	}
	return result
}

func TestSplitTextMarksSentenceEnds(t *testing.T) {
	long := strings.Repeat("palabra ", 12) + "pausa, " + strings.Repeat("palabra ", 5) + "fin."
	var got []bool
	for _, chunk := range splitText("Hola. " + long + " Adiós.") {
		got = append(got, chunk.endSentence)
	}
	if want := []bool{true, false, true, true}; !reflect.DeepEqual(got, want) {
		t.Errorf("sentence ends = %v, want %v", got, want)
	}
}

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
		{"Son las 5 p.m. y espera... ya voy, p. ej. hoy.", []string{"Son las 5 p.m. y espera... ya voy, p. ej. hoy."}},
		{"Compró pan, etc. Luego salió.", []string{"Compró pan, etc.", "Luego salió."}},
		// A period ends a sentence even without a capital letter after it
		{"hola. esto sigue. fin", []string{"hola.", "esto sigue.", "fin"}},
		// Line breaks end a sentence unless the line was wrapped
		{"A title\nThe text was\nwrapped\nhere.", []string{"A title", "The text was wrapped here."}},
		{"one\n\ntwo\r\n\r\nthree", []string{"one", "two", "three"}},
		// Nothing to say
		{" \n --- \n*** ", nil},
		{"", nil},
	} {
		if got := texts(splitText(c.text)); !reflect.DeepEqual(got, c.want) {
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
	chunks := texts(splitText(text))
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
	if got := strings.Join(texts(splitText(unbroken)), ""); got != unbroken {
		t.Errorf("unbroken text became %q", got)
	}
}
