"""網頁：案例是真的錄的、程式碼和原始碼一致、外部套件沒被動過、本機伺服器只聽自己人的。"""
from functools import partial
import hashlib
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
import re
import shutil
import subprocess
import threading
import unittest

from tools import play, record_cases
from tools.project import ROOT
from tools.session import parse, worth_showing

WEB = ROOT / "web"
VENDOR = {
    "LICENSE": "b569f629d00f2626a8100df2a1798210535621e42164dfd426a6fe5aac7b0ccd",
    "xterm.css": "854a7c0fb70e8b1a083c16797ab827299fb18744f5ad34f227b48337e33293c6",
    "xterm.mjs": "b336ec65a086c056d4804b3d4c2347da5663d3f23c3f25be866467bd8857ad59",
}
# 每個案例在網頁上會走的步驟。
STEPS = {
    "crash": "call reply call fault irq_off peer_died epoch told_root rebuild late ready call reply",
    "peek": "fault irq_off told_root rebuild denied ready",
    "alarm": "call wait_irq timeout irq irq_on late call reply",
    "forever": "many call fault irq_off peer_died epoch told_root limit nobody",
}


class DataTests(unittest.TestCase):
    def test_parse_reads_numbers_and_words(self):
        self.assertEqual(parse("t=12 fault role=1 far=0x1000 why=death"),
                         {"t": 12, "kind": "fault", "role": 1, "far": 4096, "why": "death"})

    def test_noise_is_left_out(self):
        self.assertFalse(worth_showing({"kind": "run", "role": 0}))
        self.assertFalse(worth_showing({"kind": "irq", "role": 3}))
        self.assertTrue(worth_showing({"kind": "irq", "role": 1}))
        self.assertTrue(worth_showing({"kind": "irq_off", "role": 3, "why": "death"}))

    def test_shown_code_is_the_current_source(self):
        saved = json.loads((WEB / "data/code.json").read_text(encoding="utf-8"))
        self.assertEqual(saved, record_cases.snippets(), "原始碼改過了，執行 make web-data")

    def test_third_party_files_are_untouched(self):
        for name, digest in VENDOR.items():
            self.assertEqual(hashlib.sha256((WEB / "vendor/xterm-6.0.0" / name).read_bytes()).hexdigest(), digest, name)

    def test_page_asks_nobody_else(self):
        for path in (WEB / "index.html", WEB / "style.css", *(WEB / "js").glob("*.js")):
            addresses = set(re.findall(r"https?://[^\s\"'<>)]+", path.read_text(encoding="utf-8")))
            self.assertLessEqual(addresses, {"https://github.com/JiaChangGit/micro-os", "http://www.w3.org/2000/svg"}, path.name)

    @unittest.skipUnless(shutil.which("node"), "沒有 node")
    def test_every_case_becomes_the_expected_steps(self):
        script = """
            import { readFileSync } from "node:fs";
            import { steps, CASES } from "./js/explain.js";
            import { ANIMATED, OTHERS } from "./js/terms.js";
            const cases = JSON.parse(readFileSync("data/cases.json")), code = JSON.parse(readFileSync("data/code.json")), out = {};
            const others = new Set(OTHERS.flatMap(([, words]) => words.map((word) => word[0])));
            for (const [id, one] of Object.entries(CASES)) {
              const list = steps(cases[id].events);
              out[id] = { steps: list.map((step) => step.kind).join(" "), bad: [] };
              if (!list.some((step) => step.kind === one.guess.before)) out[id].bad.push("guess");
              if (cases[id].command !== one.command) out[id].bad.push("command");
              for (const step of list) {
                if (/undefined|NaN|null/.test(step.say)) out[id].bad.push(step.say);
                if (!code[step.code]) out[id].bad.push(`code ${step.code}`);
                if (step.term && !ANIMATED[step.term]) out[id].bad.push(`term ${step.term}`);
                for (const [, word] of step.say.matchAll(/\\[\\[(.+?)\\|/g)) if (!ANIMATED[word] && word !== "rights") out[id].bad.push(word);
              }
            }
            out.words = { animated: Object.keys(ANIMATED).length, others: others.size, rights: others.has("權利（rights）") };
            for (const [id, term] of Object.entries(ANIMATED))
              for (const [what, a, b] of [...term.without, ...term.with])
                for (const name of what === "send" || what === "no" ? [a, b] : what === "set" || what === "shake" ? [a] : [])
                  if (!term.actors[name]) throw new Error(`${id}: ${name}`);
            console.log(JSON.stringify(out));
        """
        done = subprocess.run(["node", "--input-type=module", "-e", script], cwd=WEB, capture_output=True, text=True, timeout=30, check=False)
        self.assertEqual(done.returncode, 0, done.stderr)
        found = json.loads(done.stdout)
        words = found.pop("words")
        self.assertEqual({name: one["steps"] for name, one in found.items()}, STEPS)
        self.assertEqual([item for one in found.values() for item in one["bad"]], [])
        self.assertEqual(words["animated"], 12)
        self.assertTrue(words["rights"])


class ServerTests(unittest.TestCase):
    def setUp(self):
        handler = partial(play.Handler, table=play.Table(), word="right-word", directory=str(WEB))
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def ask(self, method, path, body=None, **headers):
        connection = HTTPConnection("127.0.0.1", self.port, timeout=5)
        self.addCleanup(connection.close)
        connection.request(method, path, body, {name.replace("_", "-"): value for name, value in headers.items()})
        return connection.getresponse()

    def test_serves_the_page_and_nothing_outside(self):
        self.assertEqual(self.ask("GET", "/index.html").status, 200)
        self.assertEqual(self.ask("GET", "/js/app.js").getheader("Content-Type"), "text/javascript")
        for path in ("/../README.md", "/%2e%2e/README.md", "/js/", "/run"):
            self.assertEqual(self.ask("GET", path).status, 404, path)

    def test_other_sites_cannot_type(self):
        self.assertEqual(self.ask("GET", "/index.html", Host="evil.example").status, 403)
        self.assertEqual(self.ask("POST", "/type", b"x").status, 403)
        self.assertEqual(self.ask("POST", "/type", b"x", X_Play_Pass="wrong").status, 403)
        self.assertEqual(self.ask("POST", "/run", b"", X_Play_Pass="right-word", Host="evil.example").status, 403)

    def test_only_plain_keys_go_in(self):
        for body in (b"", b"\x01", "字".encode(), b"a" * 201):
            self.assertEqual(self.ask("POST", "/type", body, X_Play_Pass="right-word").status, 400, body)
        self.assertEqual(self.ask("POST", "/type", b"time\r", X_Play_Pass="right-word").status, 410)  # 沒有人在玩


if __name__ == "__main__":
    unittest.main()
