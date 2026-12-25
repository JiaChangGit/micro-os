#!/usr/bin/env python3
"""在這個終端機裡玩 micro-os：上面是狀態看板，下面打字。Ctrl-C 或 quit 離開。"""

from __future__ import annotations

from pathlib import Path
import shutil
import subprocess
import sys
import termios

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tools.qemu_command import PROJECT_ROOT, build_qemu_command, load_config

COLUMNS, ROWS = 76, 24


def main() -> int:
    image = PROJECT_ROOT / "build/kernel.img"
    if not image.is_file():
        print("先執行 make all 建置核心。", file=sys.stderr)
        return 2
    if not (sys.stdin.isatty() and sys.stdout.isatty()):
        print("互動模式要在終端機裡執行；自動測試請用 make test-p8。", file=sys.stderr)
        return 2
    size = shutil.get_terminal_size()
    if size.columns < COLUMNS or size.lines < ROWS:
        print(f"視窗太小：需要 {COLUMNS}x{ROWS}，現在是 {size.columns}x{size.lines}。放大後再試一次。", file=sys.stderr)
        return 2
    saved = termios.tcgetattr(sys.stdin)
    try:
        return subprocess.run(build_qemu_command(load_config(), image, boot_args="case=play"), check=False).returncode
    except KeyboardInterrupt:
        return 0
    finally:
        # guest 改過捲動範圍、游標與顏色；不管怎麼結束都還原。
        termios.tcsetattr(sys.stdin, termios.TCSADRAIN, saved)
        print("\033[r\033[?25h\033[0m\033[999;1H", flush=True)


if __name__ == "__main__":
    raise SystemExit(main())
