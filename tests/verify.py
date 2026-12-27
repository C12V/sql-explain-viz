import json
import os
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

REQUIRED_FILES = [
    "index.html",
    "vercel.json",
    "css/explain.css",
    "js/pg-parser.js",
    "js/sqlite-parser.js",
    "js/diagnostics.js",
    "js/tree-svg.js",
    "js/samples.js",
    "js/app.js",
    "README.md",
    "LICENSE",
    ".gitignore",
]

FORBIDDEN_JS_PATTERNS = [
    r"\beval\s*\(",
    r"\bnew\s+Function\s*\(",
    r"\bdocument\.write\s*\(",
    r"javascript:",
    r"\.innerHTML\b",
    r"\.outerHTML\b",
    r"\.insertAdjacentHTML\b",
]

REQUIRED_SECURITY_HEADERS = {
    "Content-Security-Policy",
    "Strict-Transport-Security",
    "X-Content-Type-Options",
    "X-Frame-Options",
    "Referrer-Policy",
    "Permissions-Policy",
    "Cross-Origin-Opener-Policy",
    "Cross-Origin-Resource-Policy",
}


class SqlExplainVizVerify(unittest.TestCase):
    def test_01_required_files_exist(self):
        for rel in REQUIRED_FILES:
            p = ROOT / rel
            self.assertTrue(p.is_file(), f"Missing required file: {rel}")
            self.assertGreater(p.stat().st_size, 0, f"Empty file: {rel}")

    def test_02_vercel_json_headers(self):
        data = json.loads((ROOT / "vercel.json").read_text(encoding="utf-8"))
        self.assertIn("headers", data)
        rules = data["headers"]
        self.assertTrue(len(rules) >= 1)
        hdrs = {h["key"]: h["value"] for h in rules[0]["headers"]}
        missing = REQUIRED_SECURITY_HEADERS - set(hdrs.keys())
        self.assertEqual(missing, set(), f"Missing headers: {missing}")
        self.assertIn("default-src 'self'", hdrs["Content-Security-Policy"])
        self.assertIn("script-src 'self'", hdrs["Content-Security-Policy"])
        self.assertEqual(hdrs["X-Frame-Options"], "DENY")
        self.assertEqual(hdrs["X-Content-Type-Options"], "nosniff")

    def test_03_html_local_refs_and_no_inline_scripts(self):
        html = (ROOT / "index.html").read_text(encoding="utf-8")
        for match in re.finditer(r"<script\b([^>]*)>", html, re.IGNORECASE):
            attrs = match.group(1)
            self.assertIn("src=", attrs, "Inline <script> tag is forbidden")
            src = re.search(r'src=["\']([^"\']+)["\']', attrs).group(1)
            self.assertFalse(src.startswith(("http://", "https://", "//")), src)
            self.assertTrue((ROOT / src).is_file(), f"Missing script: {src}")

        for match in re.finditer(r'href=["\']([^"\']+)["\']', html, re.IGNORECASE):
            href = match.group(1)
            self.assertFalse(href.startswith(("http://", "https://", "//")), href)
            if not href.startswith("#"):
                self.assertTrue((ROOT / href).is_file(), f"Missing asset: {href}")

    def test_04_html_no_inline_event_handlers(self):
        html = (ROOT / "index.html").read_text(encoding="utf-8")
        self.assertIsNone(
            re.search(r"\bon[a-z]+\s*=", html, re.IGNORECASE),
            "Inline on*= handler found in index.html",
        )

    def test_05_js_security_and_dom_api(self):
        for p in sorted((ROOT / "js").glob("*.js")):
            src = p.read_text(encoding="utf-8")
            for pat in FORBIDDEN_JS_PATTERNS:
                self.assertIsNone(
                    re.search(pat, src, re.IGNORECASE),
                    f"Forbidden pattern {pat} in {p.name}",
                )
            cleaned_urls = src.replace("http://www.w3.org/2000/svg", "")
            self.assertNotIn("http://", cleaned_urls, f"External http:// URL in {p.name}")
            self.assertNotIn("https://", cleaned_urls, f"External https:// URL in {p.name}")

    def test_06_css_no_external_urls(self):
        css = (ROOT / "css/explain.css").read_text(encoding="utf-8")
        self.assertNotIn("http://", css)
        self.assertNotIn("https://", css)
        self.assertEqual(css.count("{"), css.count("}"), "Unbalanced braces in CSS")

    def test_07_js_brace_balance(self):
        str_re = re.compile(r"'(?:\\.|[^'\\])*'|\"(?:\\.|[^\"\\])*\"|//[^\n]*")
        for p in sorted((ROOT / "js").glob("*.js")):
            src = str_re.sub("", p.read_text(encoding="utf-8"))
            self.assertEqual(src.count("{"), src.count("}"), f"Unbalanced {{}} in {p.name}")
            self.assertEqual(src.count("("), src.count(")"), f"Unbalanced () in {p.name}")

    def test_08_comment_density_under_limit(self):
        for p in sorted((ROOT / "js").glob("*.js")):
            lines = p.read_text(encoding="utf-8").splitlines()
            non_empty = [l.strip() for l in lines if l.strip()]
            comment_lines = [l for l in non_empty if l.startswith("//") or l.startswith("/*") or l.startswith("*")]
            ratio = len(comment_lines) / max(len(non_empty), 1)
            self.assertLess(ratio, 0.12, f"Comment density too high in {p.name}: {ratio:.2%}")

    def test_09_readme_no_emojis_and_mentions_vercel(self):
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        emoji_re = re.compile(
            "[\U0001F300-\U0001FAFF\U00002600-\U000027BF\U0001F1E6-\U0001F1FF]"
        )
        self.assertIsNone(emoji_re.search(readme), "Emoji found in README.md")
        self.assertIn("vercel.json", readme)
        self.assertIn("EXPLAIN", readme)
        self.assertIn("SQLite", readme)

    def test_11_four_embedded_samples_present(self):
        samples_src = (ROOT / "js/samples.js").read_text(encoding="utf-8")
        ids = re.findall(r"id:\s*'([^']+)'", samples_src)
        self.assertEqual(len(ids), 4, f"Expected 4 embedded samples, got {ids}")
        self.assertIn("pg-before", ids)
        self.assertIn("pg-after", ids)
        self.assertIn("pg-analytics", ids)
        self.assertIn("sqlite-plan", ids)
        self.assertIn("external merge", samples_src)
        self.assertIn("USE TEMP B-TREE FOR ORDER BY", samples_src)

    def test_12_exclusive_time_and_row_error_logic(self):
        src = (ROOT / "js/pg-parser.js").read_text(encoding="utf-8")
        self.assertIn("actualTotal * loops", src)
        self.assertIn("Math.max(0, inclusiveTimeMs - childrenInclusiveSum)", src)
        self.assertIn("computeRowError", src)
        self.assertIn("Shared Hit Blocks", src)
        self.assertIn("Shared Read Blocks", src)
        self.assertIn("Temp Written Blocks", src)

    def test_13_sqlite_parser_and_diagnostics_rules(self):
        sqlite_src = (ROOT / "js/sqlite-parser.js").read_text(encoding="utf-8")
        diag_src = (ROOT / "js/diagnostics.js").read_text(encoding="utf-8")
        self.assertIn("COVERING INDEX", sqlite_src)
        self.assertIn("TEMP B-TREE", sqlite_src)
        self.assertIn("parseTabularLines", sqlite_src)
        self.assertIn("PG_SEQ_SCAN", diag_src)
        self.assertIn("PG_DISK_SORT", diag_src)
        self.assertIn("PG_NESTED_LOOP", diag_src)
        self.assertIn("SQLITE_TEMP_BTREE", diag_src)

    def test_14_svg_tree_uses_safe_dom_apis(self):
        svg_src = (ROOT / "js/tree-svg.js").read_text(encoding="utf-8")
        self.assertIn("createElementNS", svg_src)
        self.assertIn("replaceChildren", svg_src)
        self.assertIn("textContent", svg_src)
        self.assertIn("wheel", svg_src)
        self.assertIn("mousedown", svg_src)
        self.assertIn("zoomIn", svg_src)
        self.assertIn("zoomOut", svg_src)
        self.assertIn("fit", svg_src)

    def test_15_license_and_gitignore(self):
        lic = (ROOT / "LICENSE").read_text(encoding="utf-8")
        self.assertIn("MIT License", lic)
        self.assertIn("2026 Carlos", lic)
        gi = (ROOT / ".gitignore").read_text(encoding="utf-8")
        self.assertIn("__pycache__/", gi)
        self.assertIn("*.pyc", gi)

    def test_16_no_git_initialized(self):
        self.assertFalse((ROOT / ".git").exists(), ".git must not be initialized")


if __name__ == "__main__":
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(SqlExplainVizVerify)
    runner = unittest.TextTestRunner(verbosity=2)
    result = runner.run(suite)
    sys.exit(0 if result.wasSuccessful() else 1)
