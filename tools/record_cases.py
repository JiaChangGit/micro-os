#!/usr/bin/env python3
"""真的執行四個案例，把核心送出的事件存成網頁用的 web/data/cases.json；
再從原始碼抄出每一步對應的那幾行，存成 web/data/code.json。make web-data 會呼叫它；--check 只重跑一次，核對事件的順序和存著的一樣。"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from itertools import groupby
import json
from pathlib import Path
import re
import sys
import time

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tools.qemu_command import PROJECT_ROOT
from tools.session import Session, until, worth_showing

DATA = PROJECT_ROOT / "web/data"
# 每個案例都從剛開機開始；打左邊的命令，直到畫面出現右邊的字。
CASES = {
    "crash": ("crash rtc", "Lesson 2 of 4"),
    "peek": ("peek kernel", "root kept your place for it."),
    "alarm": ("alarm 3 1", "never both."),
    "forever": ("crash rtc forever", "you can still type."),
}
# 步驟 -> 檔案、第一行裡的字、最後一行裡的字。
SNIPPETS = {
    "call": ("kernel/task.c", "if (!exchange_open(&rpc, current, epoch))", "move(current, T_REPLY, deadline);"),
    "reply": ("kernel/task.c", "static bool complete(", "wake(client, status);"),
    "crash": ("user/rtc.c", "} else if (op == RTC_CRASH && (boot->test_case == CASE_P6_RESTART", "(void)*(volatile uint64_t *)UINT64_C(0x1000);"),
    "peek": ("user/shell.c", "static _Noreturn void die_reading(", "report(0, __LINE__);"),
    "fault": ("kernel/task.c", "} else if (kind == 0 && (frame->spsr & 15) == 0) {", "} else if (restartable(current)) service_fault(current, frame);"),
    "irq_off": ("kernel/task.c", "static void service_fault(", "s->bound = 0;"),
    "peer_died": ("kernel/task.c", "/* 原 client 必須在 epoch 更新前", "panic(\"peer completion\");"),
    "epoch": ("kernel/task.c", "if (epoch == UINT64_MAX) panic", "++epoch;"),
    "told_root": ("user/root.c", "struct syscall_result event = user_call(SYS_WAIT_DEATH, boot->control, wait", "if (event.word[0]) recover(event.word[2]);"),
    "rebuild": ("kernel/task.c", "++task[id].instance;", "load_role(id, false, a[2]);"),
    "late": ("kernel/state.c", "bool exchange_finish(", "return true;"),
    "old": ("user/rtc.c", "if (boot->instance > 1)", "== E_STALE);"),
    "ready": ("kernel/task.c", "own->bound = task[current].instance;", "irq_enable(own->irq); own->masked = false;"),
    "denied": ("kernel/task.c", "if (!(available & right)) {", "return E_RIGHTS;"),
    "wait_irq": ("user/rtc.c", "rtc_write(0x04, rtc_read(0) + (uint32_t)seconds);", "struct syscall_result event = user_call(SYS_WAIT"),
    "timeout": ("kernel/task.c", "case T_REPLY:", "break;"),
    "irq": ("kernel/task.c", "irq_disable(id); service[role].masked = true;", "wake(role, E_OK);"),
    "irq_on": ("kernel/task.c", "else if (mmio_read(own->masked_status) & own->bit) {", "irq_enable(own->irq); own->masked = false;"),
    "limit": ("kernel/task.c", "else if (service[a[1]].restarts == RESTART_LIMIT", "result(current, E_LIMIT);"),
    "nobody": ("kernel/task.c", "else if (task[1].wait.state == T_DEAD) {", "result(current, E_PEER_DIED);"),
}


def plain(text: str) -> str:
    """畫面上的字，拿掉游標和顏色的控制碼。"""
    text = re.sub(r"\x1b(\[[0-9;?]*[A-Za-z]|[78])", "", text)
    return text.replace("\r", "")


def record(command: str, end: str) -> dict:
    with Session() as session:
        until(session, "crash rtc")
        session.read(0.3)
        session.type(command + "\r")
        events = until(session, end)
        quiet = time.monotonic() + 0.4
        while time.monotonic() < quiet:
            events += session.read(0.1) or []
    screen = plain("".join(event["text"] for event in events if event["kind"] == "screen"))
    screen = screen.split("\n", 1)[1]                     # 第一行是打進去的命令
    screen = re.split(r"\nLesson \d of 4|\nAll 4 lessons|\n> ", screen)[0]
    return {"command": command, "screen": screen.strip(), "events": [event for event in events if event["kind"] != "screen" and worth_showing(event)]}


def snippets(root: Path = PROJECT_ROOT) -> dict:
    found = {}
    for name, (path, first, last) in SNIPPETS.items():
        lines = (root / path).read_text(encoding="utf-8").splitlines()
        starts = [number for number, line in enumerate(lines) if first in line]
        if len(starts) != 1:
            raise ValueError(f"{name}: {path} 裡要剛好有一行含有 {first!r}，現在是 {len(starts)} 行")
        start = starts[0]
        end = next((number for number in range(start, min(start + 25, len(lines))) if last in lines[number]), None)
        if end is None:
            raise ValueError(f"{name}: {path}:{start + 1} 之後找不到 {last!r}")
        # 送事件給網頁、印紀錄的那幾行和這一步在做什麼無關，拿掉。
        body = "\n".join(lines[start:end + 1]) + "\n"
        kept = re.sub(r"(?m)^[ ]*(?:trace|kprintf)\([^;]*;\n", "", body).splitlines()
        margin = min(len(line) - len(line.lstrip()) for line in kept if line.strip())
        found[name] = {"file": path, "line": start + 1, "text": "\n".join(line[margin:] for line in kept)}
    return found


def write(name: str, value: dict) -> None:
    DATA.mkdir(parents=True, exist_ok=True)
    text = json.dumps(value, ensure_ascii=False, indent=1)
    text = re.sub(r"\{\n\s+\"t\": [^{}]*\}", lambda found: re.sub(r"\s*\n\s*", " ", found[0]), text)  # 一件事一行
    (DATA / name).write_text(text + "\n", encoding="utf-8")


def order(case: dict) -> list[tuple]:
    """發生了哪些事、誰、照什麼順序。時間每次不同，不比；連續問不到人只算一次。"""
    return [key for key, _ in groupby((event["kind"], event.get("role", event.get("by"))) for event in case["events"])]


def check() -> int:
    saved = json.loads((DATA / "cases.json").read_text(encoding="utf-8"))
    with ThreadPoolExecutor(len(CASES)) as pool:
        now = dict(zip(CASES, pool.map(lambda case: record(*case), CASES.values())))
    wrong = [name for name in CASES if order(now[name]) != order(saved[name])]
    print(f"web cases: {'FAIL ' + ', '.join(wrong) if wrong else 'PASS'}")
    return 1 if wrong else 0


def main() -> int:
    if "--check" in sys.argv[1:]:
        return check()
    write("code.json", snippets())
    if "--code-only" in sys.argv[1:]:
        return 0
    cases = {name: record(*case) for name, case in CASES.items()}
    write("cases.json", cases)
    for name, case in cases.items():
        print(f"{name}: {len(case['events'])} 件事，{(case['events'][-1]['t'] - case['events'][0]['t']) / 1e6:.3f} 秒")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
