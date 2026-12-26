package main

import (
	"regexp"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

// espeak-ng reads symbols by name ("asterisk", "smiling face") and spells out
// addresses, so what only makes sense on screen is removed before synthesis.

const (
	bullet = `•‣⁃◦▪▫●○■□`
	// pictures are emojis, arrows, and other drawings, with their modifiers.
	pictures = `\x{1F000}-\x{1FAFF}\x{2190}-\x{21FF}\x{2300}-\x{23FF}\x{2500}-\x{27BF}\x{2B00}-\x{2BFF}\x{FE00}-\x{FE0F}\x{20E3}`
)

type replacement struct {
	pattern *regexp.Regexp
	with    string
}

// The order matters: for example, addresses may contain "_" and "#".
var replacements = []replacement{
	// Markdown links and images: keep the text.
	{regexp.MustCompile(`!?\[([^\]\n]*)\]\([^)\s]*(?:\s+"[^"\n]*")?\)`), "$1"},
	// Footnote marks, as in Wikipedia: "word[12]".
	{regexp.MustCompile(`([\p{L}\p{N}\p{P}])(?:\[\d{1,3}\])+`), "$1"},
	{regexp.MustCompile(`(?m)^[ \t]*(?:>[ \t]*)+`), ""}, // quotes
	// Blank lines keep headings and list items apart from the lines around them,
	// even from those in lowercase.
	{regexp.MustCompile(`(?m)^[ \t]*#{1,6}[ \t]+(.*)$`), "\n$1\n"},
	{regexp.MustCompile(`(?m)^[ \t]*(?:[-*+–—][ \t]+(?:\[[ xX]\][ \t]+)?|[` + bullet + pictures + `]+[ \t]*)`), "\n"},
	{regexp.MustCompile("(?m)^[ \t]*(?:```|~~~).*$"), ""}, // code fences
	{regexp.MustCompile(`(?m)^[ \t]*\||\|[ \t]*$`), ""},   // table borders
	// Separators inside a line become a short pause.
	{regexp.MustCompile(`[ \t]+[|·→⇒➜` + bullet + `]+[ \t]+`), ", "},
	{regexp.MustCompile(`[` + pictures + `©®™]+`), " "},
	{regexp.MustCompile("[-=_*~#]{3,}|~~|`"), " "}, // rules, strikethrough, code
	// Bold and italics: marks at the edge of a word. "3 * 4" and "a_b" stay.
	{regexp.MustCompile(`(^|[^\p{L}\p{N}*_])[*_]+([^\s*_])`), "$1$2"},
	{regexp.MustCompile(`([^\s*_])[*_]+([^\p{L}\p{N}*_]|$)`), "$1$2"},
	{regexp.MustCompile(`#(\p{L})`), "$1"}, // hashtags
	// Spaces that the removals leave before punctuation.
	{regexp.MustCompile(`[ \t]+([.,;:!?…]+)([ \t\n]|$)`), "$1$2"},
}

var link = regexp.MustCompile(`(?i)<?\b(?:https?://|www\.)[^\s<>"]+>?`)

func cleanText(text string) string {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = norm.NFC.String(strings.Map(cleanRune, text)) // joins letters and accents
	text = expandCompatible(text)
	for i, r := range replacements {
		if i == 1 { // after the links, which contain addresses
			text = link.ReplaceAllStringFunc(text, siteName)
		}
		text = r.pattern.ReplaceAllString(text, r.with)
	}
	return text
}

// cleanRune drops invisible characters and those without a standard meaning,
// such as icons from a page's own font.
func cleanRune(r rune) rune {
	switch {
	case r == '\n' || r == '\r' || r == '\u2028' || r == '\u2029':
		return '\n'
	case unicode.IsSpace(r):
		return ' '
	case unicode.In(r, unicode.Cc, unicode.Cf, unicode.Co) || r == unicode.ReplacementChar:
		return -1
	}
	return r
}

// expandCompatible turns decorative letters into plain ones: "ﬁ" from PDFs,
// "𝗕𝗼𝗹𝗱" from social networks, and full-width letters.
func expandCompatible(text string) string {
	var result strings.Builder
	for _, r := range text {
		if r >= 0xFB00 && r <= 0xFB06 || r >= 0xFF01 && r <= 0xFF5E || r >= 0x1D400 && r <= 0x1D7FF {
			result.WriteString(norm.NFKC.String(string(r)))
		} else {
			result.WriteRune(r)
		}
	}
	return result.String()
}

// siteName shortens "https://www.example.com/a?b=c." to "example.com.".
func siteName(url string) string {
	url = strings.Trim(url, "<>")
	site := strings.TrimRight(url, `.,;:!?…*_'`+closing)
	after := url[len(site):]
	if _, rest, found := strings.Cut(site, "://"); found {
		site = rest
	}
	if end := strings.IndexAny(site, "/?#"); end >= 0 {
		site = site[:end]
	}
	site = site[strings.LastIndex(site, "@")+1:] // user:password@
	site, _, _ = strings.Cut(site, ":")          // port
	if len(site) > 4 && strings.EqualFold(site[:4], "www.") {
		site = site[4:]
	}
	return site + after
}
