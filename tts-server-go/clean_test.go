package main

import (
	"reflect"
	"testing"
)

func TestCleanText(t *testing.T) {
	for _, c := range []struct {
		text string
		want []string // as chunks, to check the sentences too
	}{
		// Emojis and symbols
		{"Hola 😀 amigo. 👩‍👩‍👧 Listo ✅!", []string{"Hola amigo.", "Listo!"}},
		{"👍🏽 🇨🇱 ❤️", nil},
		{"1️⃣ Primero", []string{"1 Primero"}},
		{"Marca™ © 2026, 25 °C, 5 € y 20 %", []string{"Marca 2026, 25 °C, 5 € y 20 %"}},
		// Addresses
		{"Mira https://www.example.com/a_b/c?x=1#y. Luego sigue.", []string{"Mira example.com.", "Luego sigue."}},
		{"(ver www.example.com/a) y <http://me:pw@monet.ppamo:5002/>", []string{"(ver example.com) y monet.ppamo"}},
		{"Lee [la guía](https://a.com/b_c \"Guía\") y ![un gato](gato.png).", []string{"Lee la guía y un gato."}},
		{"Escribe a ana_p@example.com", []string{"Escribe a ana_p@example.com"}},
		// Lists: every item is a sentence, even in lowercase
		{"Compra:\n- pan\n* leche\n• té\n•café\n✅ sal\n- [x] azúcar\n1. miel",
			[]string{"Compra:", "pan", "leche", "té", "café", "sal", "azúcar", "1.", "miel"}},
		{"Hoy hizo\n-5 grados", []string{"Hoy hizo", "-5 grados"}},
		{"5 min · Ajustes → Red | Wifi", []string{"5 min, Ajustes, Red, Wifi"}},
		// Marks
		{"# Título\n> una cita que\n> continúa", []string{"Título", "una cita que continúa"}},
		{"Es **muy** *fácil*, __de__ _verdad_ y ***ya***. ~~No~~ `ls -l` **¡Sí!**",
			[]string{"Es muy fácil, de verdad y ya.", "No ls -l ¡Sí!"}},
		{"*a* *b* (**c**)", []string{"a b (c)"}},
		{"3 * 4 = 12, 2*3, nombre_archivo, C# y #5", []string{"3 * 4 = 12, 2*3, nombre_archivo, C# y #5"}},
		{"#Chile gana", []string{"Chile gana"}},
		{"```go\ncódigo\n```\n---\nfin", []string{"código", "fin"}},
		{"| Voz | Idioma |\n|---|:---:|\n| Amy | Inglés |", []string{"Voz, Idioma", "Amy, Inglés"}},
		{"Nació en 1923.[3][12] Creció.", []string{"Nació en 1923.", "Creció."}},
		// Odd characters
		{"cafe\u0301 y n\u0303u", []string{"café y ñu"}},
		{"el ﬁn, 𝗛𝗼𝗹𝗮 Ａ", []string{"el fin, Hola A"}},
		{"co\u00ADsa\u200B \uE001uno\u00A0dos\x00\uFFFD\ttres", []string{"cosa uno dos tres"}},
		{"uno\u2028Dos\rTres", []string{"uno", "Dos", "Tres"}},
		// Ordinary text does not change
		{"—¿Vienes? —dijo él—. «Sí», respondió; ½ taza (o más)… a las 10:30.",
			[]string{"—¿Vienes? —dijo él—.", "«Sí», respondió; ½ taza (o más)… a las 10:30."}},
	} {
		if got := texts(splitText(c.text)); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%q\n got %q\nwant %q", c.text, got, c.want)
		}
	}
}
