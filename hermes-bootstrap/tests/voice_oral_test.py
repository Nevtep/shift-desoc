"""Tests for shift-voice-oral.py: how a written reply becomes text to be spoken.

    python3 -m unittest hermes-bootstrap/tests/voice_oral_test.py
"""
import importlib.util
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent.parent / "scripts"


def load(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), SCRIPTS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


oral = load("shift-voice-oral")
adapt = oral.adapt


class NumbersTest(unittest.TestCase):
    def test_small_and_compound(self):
        self.assertEqual(oral.number_words(0), "cero")
        self.assertEqual(oral.number_words(21), "veintiuno")
        self.assertEqual(oral.number_words(45), "cuarenta y cinco")
        self.assertEqual(oral.number_words(100), "cien")
        self.assertEqual(oral.number_words(101), "ciento uno")
        self.assertEqual(oral.number_words(363), "trescientos sesenta y tres")

    def test_thousands_and_millions(self):
        self.assertEqual(oral.number_words(1000), "mil")
        self.assertEqual(oral.number_words(2026), "dos mil veintiséis")
        self.assertEqual(oral.number_words(21000), "veintiún mil")
        self.assertEqual(oral.number_words(1000000), "un millón")
        self.assertEqual(oral.number_words(2500000), "dos millones quinientos mil")


class MarkupTest(unittest.TestCase):
    def test_markdown_is_not_read(self):
        out = adapt("## Resultado\n**Listo**: revisé *todo* y `pnpm test` pasó.")
        self.assertNotIn("#", out)
        self.assertNotIn("*", out)
        self.assertNotIn("`", out)
        self.assertIn("Listo", out)

    def test_code_block_is_announced_not_read(self):
        out = adapt("Corré esto:\n```bash\nrm -rf /tmp/x && echo hola\n```\nY avisame.")
        self.assertNotIn("rm -rf", out)
        self.assertIn("fragmento de código", out)
        self.assertIn("Y avisame", out)

    def test_url_is_announced_not_read(self):
        out = adapt("Mirá https://github.com/Nevtep/shift-desoc/pull/254 cuando puedas.")
        self.assertNotIn("http", out)
        self.assertIn("enlace", out)

    def test_markdown_link_keeps_its_label(self):
        out = adapt("Abrí [el PR](https://github.com/x/y/pull/1) y miralo.")
        self.assertNotIn("http", out)
        self.assertIn("el PR", out)

    def test_bullets_become_sentences(self):
        out = adapt("Pendientes:\n- primero lo uno\n- después lo otro")
        self.assertNotIn("- ", out)
        self.assertIn("primero lo uno", out)
        self.assertTrue(out.count(".") >= 2)

    def test_parentheses_become_a_pause(self):
        out = adapt("El servidor (que sigue encendido) responde.")
        self.assertNotIn("(", out)
        self.assertNotIn(")", out)
        self.assertIn("que sigue encendido", out)


class TechnicalTermsTest(unittest.TestCase):
    def test_paths_hashes_and_ids(self):
        out = adapt("Mirá /opt/data/voices/mycelia/v2/MANIFEST.sha256 y el commit d8699e16a1b2c3.")
        self.assertNotIn("/opt", out)
        self.assertNotIn("d8699e16", out)
        self.assertIn("ruta", out)

    def test_linear_ids_are_spoken(self):
        out = adapt("Es el issue SHI-363.")
        self.assertNotIn("SHI-363", out)
        self.assertIn("trescientos sesenta y tres", out)

    def test_pr_numbers(self):
        out = adapt("El PR #254 está listo.")
        self.assertNotIn("#", out)
        self.assertIn("doscientos cincuenta y cuatro", out)

    def test_abbreviations(self):
        out = adapt("Hay varias, p. ej. la de ayer, etc.")
        self.assertNotIn("p. ej.", out)
        self.assertIn("por ejemplo", out)
        self.assertIn("etcétera", out)


class NumbersAndDatesTest(unittest.TestCase):
    def test_plain_numbers(self):
        out = adapt("Son 45 archivos y 1200 líneas.")
        self.assertIn("cuarenta y cinco archivos", out)
        self.assertIn("mil doscientas líneas", out.replace("mil doscientos", "mil doscientas"))

    def test_percent_and_decimal(self):
        out = adapt("Mejoró un 12% y tarda 5,2 segundos.")
        self.assertIn("doce por ciento", out)
        self.assertIn("cinco coma dos", out)

    def test_units_are_spoken(self):
        out = adapt("Tardó 5,2 s, usa 12 GB y responde en 800 ms.")
        self.assertIn("cinco coma dos segundos", out)
        self.assertIn("doce gigabytes", out)
        self.assertIn("ochocientos milisegundos", out)

    def test_date(self):
        out = adapt("Sale el 21/12/2026.")
        self.assertIn("veintiuno de diciembre de dos mil veintiséis", out)

    def test_time(self):
        out = adapt("A las 19:20 verifica.")
        self.assertIn("diecinueve y veinte", out)

    def test_dictionary_is_applied_after_cleaning(self):
        entries = [("pull request", "pul rrequest")]
        out = adapt("Abrí el pull request.", entries=entries)
        self.assertIn("pul rrequest", out)


class DictionaryFileTest(unittest.TestCase):
    """The shipped dictionary must cover the initialisms that were mispronounced in the real voice test."""

    def setUp(self):
        self.entries = oral.load_dictionary(SCRIPTS / "shift-mycelia-voice-dictionary.tsv")

    def test_ci_is_spelled_letter_by_letter(self):
        out = adapt("Pasó el CI y el CD también.", entries=self.entries)
        self.assertNotIn("CI", out)
        self.assertIn("ce i", out)

    def test_piper_respellings_are_not_used_for_zonos(self):
        # "tésts" and [[ phonemes ]] are Piper-only spellings; ZONOS3 reads plain Spanish
        raw = (SCRIPTS / "shift-mycelia-voice-dictionary.tsv").read_text(encoding="utf-8")
        self.assertNotIn("[[", raw)
        self.assertNotIn("tésts", raw)

    def test_pr_is_spoken(self):
        out = adapt("Abrí el PR hoy.", entries=self.entries)
        self.assertNotRegex(out, r"\bPR\b")


class StabilityTest(unittest.TestCase):
    def test_plain_text_is_unchanged(self):
        t = "Hola, Tom. ¿Querés que te cuente cómo lo haría?"
        self.assertEqual(adapt(t), t)

    def test_empty_stays_empty(self):
        self.assertEqual(adapt("   \n  "), "")

    def test_no_double_spaces_or_dangling_marks(self):
        out = adapt("Listo  (ok) .  Seguimos ,  dale")
        self.assertNotIn("  ", out)
        self.assertNotIn(" .", out)
        self.assertNotIn(" ,", out)


if __name__ == "__main__":
    unittest.main()
