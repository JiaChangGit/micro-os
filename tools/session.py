"""開一次 play-web：打字進去，拿到畫面上的字和核心的事件。網頁和錄製案例共用這一份。"""

from __future__ import annotations

import os
import selectors
import subprocess
import time

if __package__ in (None, ""):
    import sys
    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tools.qemu_command import PROJECT_ROOT, build_qemu_command, load_config


def parse(line: str) -> dict:
    """`t=12 call by=3 token=1` 變成 {"t": 12, "kind": "call", "by": 3, "token": 1}。"""
    first, kind, *rest = line.split()
    event = {"t": int(first.removeprefix("t=")), "kind": kind}
    for part in rest:
        key, _, value = part.partition("=")
        event[key] = int(value, 0) if value[:1].isdigit() else value
    return event


def worth_showing(event: dict) -> bool:
    """排程、開始等訊息、鍵盤的中斷每一刻都有，和案例要講的事無關，不放進網頁。"""
    if event["kind"] in ("run", "listen"):
        return False
    keyboard = event["kind"] == "irq" or (event["kind"] == "irq_on" and event["why"] == "ack")
    return not (keyboard and event["role"] == 3)


class Session:
    def __init__(self) -> None:
        read_end, write_end = os.pipe()
        command = build_qemu_command(load_config(), PROJECT_ROOT / "build/kernel.img", boot_args="case=play-web",
                                     trace_path=f"/dev/fd/{write_end}")
        self.process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                        pass_fds=(write_end,), start_new_session=True)
        os.close(write_end)
        self._trace, self._rest = read_end, b""
        self._selector = selectors.DefaultSelector()
        self._selector.register(self.process.stdout.fileno(), selectors.EVENT_READ, "screen")
        self._selector.register(read_end, selectors.EVENT_READ, "trace")

    def type(self, text: str) -> None:
        assert self.process.stdin is not None
        self.process.stdin.write(text.encode("ascii"))
        self.process.stdin.flush()

    def read(self, wait: float) -> list[dict] | None:
        """這段時間裡發生的事；None 表示系統停了。"""
        found: list[dict] = []
        if not self._selector.get_map():
            return None
        for key, _ in self._selector.select(wait):
            chunk = os.read(key.fd, 65536)
            if not chunk:
                self._selector.unregister(key.fd)
            elif key.data == "screen":
                found.append({"kind": "screen", "text": chunk.decode("utf-8", errors="replace")})
            else:
                *lines, self._rest = (self._rest + chunk).split(b"\n")
                found += [parse(line.decode("ascii")) for line in lines if line]
        return found

    def close(self) -> None:
        if self._trace < 0:
            return
        trace, self._trace = self._trace, -1
        if self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
        self._selector.close()
        for stream in (self.process.stdin, self.process.stdout):
            if stream:
                try:
                    stream.close()
                except BrokenPipeError:
                    pass
        os.close(trace)

    def __enter__(self) -> "Session":
        return self

    def __exit__(self, *_) -> None:
        self.close()


def until(session: Session, text: str, limit: float = 15) -> list[dict]:
    """讀到畫面上出現這段字為止。"""
    events, seen, end = [], "", time.monotonic() + limit
    while time.monotonic() < end:
        new = session.read(0.2)
        if new is None:
            break
        events += new
        seen += "".join(item["text"] for item in new if item["kind"] == "screen")
        if text in seen:
            return events
    raise TimeoutError(f"畫面沒有出現：{text!r}，最後看到：{seen[-200:]!r}")
