package main

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// Audio is sent chunk by chunk, so a short first chunk gets sound started
// sooner. The limit then grows with the text already sent, whose audio covers
// the time needed to generate a longer chunk.
const (
	firstChunk = 100
	maxChunk   = 220
)

const (
	opening = `([{¿¡"'“‘«—-`
	closing = `)]}"'”’»`
)

var invisible = strings.NewReplacer("\u00AD", "", "\u200B", "", "\u2060", "", "\uFEFF", "", "\r\n", "\n", "\r", "\n")

// abbreviations never end a sentence.
var abbreviations = map[string]bool{
	"Sr.": true, "Sra.": true, "Srta.": true, "Dr.": true, "Dra.": true, "Ud.": true, "Uds.": true,
	"Lic.": true, "Ing.": true, "Prof.": true, "EE.": true, "pág.": true, "art.": true, "núm.": true,
	"Mr.": true, "Mrs.": true, "Ms.": true, "Jr.": true, "St.": true, "vs.": true, "e.g.": true, "i.e.": true,
	"p.": true, "ej.": true,
}

// finalAbbreviations end a sentence unless a lowercase word follows. So does
// any word with several periods, such as "a.m." or "wait...".
var finalAbbreviations = map[string]bool{"etc.": true, "UU.": true, "aprox.": true}

type chunk struct {
	text        string
	endSentence bool // false if the sentence continues in the next chunk
}

// splitText divides text into sentences, and long sentences into clauses.
func splitText(text string) []chunk {
	var chunks []chunk
	sent := 0
	for _, paragraph := range paragraphs(text) {
		for _, sentence := range sentences(paragraph) {
			for len(sentence) > 0 {
				var head []string
				head, sentence = cut(sentence, min(maxChunk, firstChunk+sent))
				text := strings.Join(head, " ")
				if strings.ContainsFunc(text, isSpoken) {
					chunks = append(chunks, chunk{text: text})
					sent += utf8.RuneCountInString(text)
				}
			}
			if len(chunks) > 0 {
				chunks[len(chunks)-1].endSentence = true
			}
		}
	}
	return chunks
}

func isSpoken(r rune) bool { return unicode.IsLetter(r) || unicode.IsNumber(r) }

// paragraphs returns the words of each line. A line that starts in lowercase
// continues the one before it: the text was wrapped to a fixed width.
func paragraphs(text string) [][]string {
	var result [][]string
	afterBlank := true
	for line := range strings.SplitSeq(invisible.Replace(text), "\n") {
		words := strings.Fields(line)
		if len(words) == 0 {
			afterBlank = true
			continue
		}
		if !afterBlank && startsLower(words[0]) {
			last := len(result) - 1
			result[last] = append(result[last], words...)
		} else {
			result = append(result, words)
		}
		afterBlank = false
	}
	return result
}

func sentences(words []string) [][]string {
	var result [][]string
	start := 0
	for i, word := range words {
		if i == len(words)-1 || endsSentence(word, words[i+1]) {
			result = append(result, words[start:i+1])
			start = i + 1
		}
	}
	return result
}

func endsSentence(word, next string) bool {
	continues := startsLower(next)
	word = strings.TrimRight(word, closing)
	if !strings.HasSuffix(word, ".") {
		last, _ := utf8.DecodeLastRuneInString(word)
		return !continues && strings.ContainsRune("!?…", last)
	}
	word = strings.TrimLeft(word, opening)
	initial, size := utf8.DecodeRuneInString(word)
	isInitial := unicode.IsUpper(initial) && word[size:] == "."
	if abbreviations[word] || isInitial {
		return false
	}
	return !continues || !finalAbbreviations[word] && strings.Count(word, ".") == 1
}

func startsLower(word string) bool {
	first, _ := utf8.DecodeRuneInString(strings.TrimLeft(word, opening))
	return unicode.IsLower(first)
}

// cut takes up to limit characters from words, ending at the last clause break
// that fits, else at the last word, else inside a word.
func cut(words []string, limit int) (head, rest []string) {
	length, clause := 0, 0
	for i, word := range words {
		length += utf8.RuneCountInString(word)
		if length > limit {
			switch {
			case clause > 0:
				return words[:clause], words[clause:]
			case i > 0:
				return words[:i], words[i:]
			}
			letters := []rune(word)
			return []string{string(letters[:limit])},
				append([]string{string(letters[limit:])}, words[1:]...)
		}
		if last, _ := utf8.DecodeLastRuneInString(word); length >= limit/4 && strings.ContainsRune(",;:—)", last) {
			clause = i + 1
		}
		length++ // the space
	}
	return words, nil
}
