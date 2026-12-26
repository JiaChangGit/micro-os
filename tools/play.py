#!/usr/bin/env python3
"""玩 micro-os。預設開一個網頁：可以打字，圖上照真的發生的順序演出來。
沒有瀏覽器時用 --terminal，在這個終端機裡玩。兩種都是 Ctrl-C 離開。"""

from __future__ import annotations

import argparse
from functools import partial
import hmac
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import secrets
import shutil
import signal
import subprocess
import sys
import termios
import threading
import time
import webbrowser

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tools.qemu_command import PROJECT_ROOT, build_qemu_command, load_config
from tools.session import Session, worth_showing

COLUMNS, ROWS = 76, 24
IMAGE = PROJECT_ROOT / "build/kernel.img"
KEYS = {*range(0x20, 0x7F), 0x0D, 0x7F}  # 看得見的字、Enter、倒退鍵


class Table:
    """現在正在玩的那一場。重新整理網頁就換一場，舊的收掉。"""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.session: Session | None = None

    def sit(self, session: Session | None) -> None:
        with self.lock:
            old, self.session = self.session, session
        if old:
            old.process.terminate()  # 讀它的那條執行緒看到結束，自己收尾

    def type(self, text: str) -> bool:
        with self.lock:
            if not self.session or self.session.process.poll() is not None:
                return False
            self.session.type(text)
            return True


class Handler(SimpleHTTPRequestHandler):
    """只給這台電腦的瀏覽器用。網址帶一組隨機的通行碼，別的網站就算猜到埠號也送不進字來。"""

    def __init__(self, *args, table: Table, word: str, **kwargs) -> None:
        self.table, self.word = table, word
        super().__init__(*args, **kwargs)

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        super().end_headers()

    def log_message(self, *args) -> None:
        pass

    def list_directory(self, path):
        self.send_error(404)

    def _from_here(self) -> bool:
        port = self.server.server_address[1]
        return self.headers.get("Host") in (f"127.0.0.1:{port}", f"localhost:{port}")

    def send_head(self):
        if not self._from_here():
            self.send_error(403)
            return None
        return super().send_head()

    def do_POST(self) -> None:
        if not self._from_here() or not hmac.compare_digest(self.headers.get("X-Play-Pass", "").encode(), self.word.encode()):
            self.send_error(403)
        elif self.path == "/run":
            self._run()
        elif self.path == "/type":
            self._type()
        else:
            self.send_error(404)

    def _type(self) -> None:
        length = self.headers.get("Content-Length", "")
        body = self.rfile.read(int(length)) if length.isdigit() and int(length) <= 200 else b""
        if not body or not set(body) <= KEYS:
            self.send_error(400)
            return
        self.send_response(204 if self.table.type(body.decode("ascii")) else 410)
        self.end_headers()

    def _run(self) -> None:
        try:
            session = Session()
        except OSError as error:
            self.send_error(500, "QEMU did not start")
            print(f"QEMU 開不起來：{error}", file=sys.stderr)
            return
        self.table.sit(session)
        beat = time.monotonic()
        try:
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
            self.end_headers()
            while (events := session.read(0.2)) is not None:
                lines = [json.dumps(event, ensure_ascii=False) + "\n" for event in events if worth_showing(event)]
                if time.monotonic() - beat > 1:  # 空行：網頁關掉了，寫不出去才會知道
                    lines.append("\n")
                    beat = time.monotonic()
                if lines:
                    self.wfile.write("".join(lines).encode("utf-8"))
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            session.close()


def open_browser(url: str) -> None:
    """WSL 裡沒有自己的瀏覽器，請 Windows 打開。"""
    try:
        if "microsoft" in Path("/proc/version").read_text(encoding="ascii", errors="replace").lower() and shutil.which("rundll32.exe"):
            subprocess.run(["rundll32.exe", "url.dll,FileProtocolHandler", url], check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20)
        else:
            webbrowser.open(url)
    except (OSError, subprocess.SubprocessError):
        pass  # 網址已經印出來了


def in_browser(port: int, open_page: bool) -> int:
    table, word = Table(), secrets.token_urlsafe(18)
    server = ThreadingHTTPServer(("127.0.0.1", port), partial(Handler, table=table, word=word, directory=str(PROJECT_ROOT / "web")))
    server.daemon_threads = True
    url = f"http://localhost:{server.server_address[1]}/#play={word}"
    print(f"在瀏覽器打開（只有這台電腦連得到）：\n\n  {url}\n\n沒有自動打開，就把上面那一行貼到瀏覽器。玩完在這裡按 Ctrl-C。", flush=True)
    for number in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(number, signal.default_int_handler)  # 關掉終端機也要把 QEMU 收掉
    if open_page:
        threading.Thread(target=open_browser, args=(url,), daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n結束。")
    finally:
        table.sit(None)
        server.server_close()
    return 0


def in_terminal() -> int:
    if not (sys.stdin.isatty() and sys.stdout.isatty()):
        print("互動模式要在終端機裡執行；自動測試請用 make test-p8。", file=sys.stderr)
        return 2
    size = shutil.get_terminal_size()
    if size.columns < COLUMNS or size.lines < ROWS:
        print(f"視窗太小：需要 {COLUMNS}x{ROWS}，現在是 {size.columns}x{size.lines}。放大後再試一次。", file=sys.stderr)
        return 2
    saved = termios.tcgetattr(sys.stdin)
    try:
        return subprocess.run(build_qemu_command(load_config(), IMAGE, boot_args="case=play"), check=False).returncode
    except KeyboardInterrupt:
        return 0
    finally:
        # guest 改過捲動範圍、游標與顏色；不管怎麼結束都還原。
        termios.tcsetattr(sys.stdin, termios.TCSADRAIN, saved)
        print("\033[r\033[?25h\033[0m\033[999;1H", flush=True)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--terminal", action="store_true", help="在這個終端機裡玩，不開網頁")
    parser.add_argument("--port", type=int, default=0, help="網頁用的埠號；預設找一個空的")
    parser.add_argument("--no-open", action="store_true", help="只印網址，不自動打開瀏覽器")
    args = parser.parse_args(argv)
    if not IMAGE.is_file():
        print("先執行 make all 建置核心。", file=sys.stderr)
        return 2
    return in_terminal() if args.terminal else in_browser(args.port, not args.no_open)


if __name__ == "__main__":
    raise SystemExit(main())
