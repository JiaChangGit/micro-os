#!/usr/bin/env python3
"""照固定的打字順序玩一次，錄成 asciicast v2（build/play.cast），用來做 README 的動畫。

錄的是真的執行；轉成 GIF 用 agg，命令在 docs/tooling.md。
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import pty
import select
import subprocess
import sys
import time

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tools.qemu_command import PROJECT_ROOT, build_qemu_command, load_config

COLUMNS, ROWS = 64, 22
# 等到畫面出現左邊的字，停一下，再打右邊的命令。
SCRIPT = [
    ("Lesson 1 of 4", 1.2, "crash rtc"),
    ("Lesson 2 of 4", 1.6, "peek kernel"),
    ("Lesson 3 of 4", 2.5, None),
]
LIMIT_S = 60


def record() -> dict:
    master, slave = pty.openpty()
    command = build_qemu_command(load_config(), PROJECT_ROOT / "build/kernel.img", boot_args="case=play")
    process = subprocess.Popen(command, stdin=slave, stdout=slave, stderr=subprocess.DEVNULL, start_new_session=True)
    os.close(slave)
    started, events, seen, typing = time.monotonic(), [], "", []
    steps = list(SCRIPT)
    stop_at = None
    try:
        while time.monotonic() - started < LIMIT_S:
            now = time.monotonic()
            if stop_at and now >= stop_at:
                return {"events": events}
            if typing and now >= typing[0][0]:
                os.write(master, typing.pop(0)[1].encode())
            if select.select([master], [], [], 0.01)[0]:
                chunk = os.read(master, 65536).decode("utf-8", errors="replace")
                events.append([round(time.monotonic() - started, 4), "o", chunk])
                seen += chunk
            if steps and steps[0][0] in seen:
                _, pause, text = steps.pop(0)
                seen = ""
                if text is None:
                    stop_at = time.monotonic() + pause
                else:
                    keys = [*text, "\r"]
                    typing = [(time.monotonic() + pause + index * 0.07 + (0.35 if key == "\r" else 0), key)
                              for index, key in enumerate(keys)]
        raise TimeoutError(f"畫面沒有出現：{steps[0][0] if steps else '結尾'}")
    finally:
        process.terminate()
        process.wait(timeout=5)
        os.close(master)


def main() -> int:
    target = PROJECT_ROOT / "build/play.cast"
    events = record()["events"]
    header = {"version": 2, "width": COLUMNS, "height": ROWS, "title": "micro-os"}
    with target.open("w", encoding="utf-8") as stream:
        for row in (header, *events):
            stream.write(json.dumps(row, ensure_ascii=False) + "\n")
    print(f"{target}: {events[-1][0]:.1f} s")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
