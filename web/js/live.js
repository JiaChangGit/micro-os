// 接到 tools/play.py：畫面上的字和核心的事件從 /run 一行一行送來，打的字送到 /type。
import { Terminal } from "../vendor/xterm-6.0.0/xterm.mjs";

const QUIET_MS = 2600; // 這麼久沒有新的事，就當作這一行做完了

export async function connect(pass, { entered, happened, quieted, rebooted }) {
  const $ = (id) => document.getElementById(id), headers = { "X-Play-Pass": pass };
  document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href: "vendor/xterm-6.0.0/xterm.css" }));
  $("terminal").hidden = false;
  const terminal = new Terminal({ cols: 76, rows: 13, cursorBlink: true, fontSize: 14, fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--mono"), theme: { background: "#14181b" } });
  terminal.open($("screen"));

  let line = "", sending = Promise.resolve(), seen = performance.now();
  function type(text) {
    for (const key of text) {
      if (key === "\r") { const typed = line.trim().toLowerCase().replace(/ +/g, " "); line = ""; if (typed) entered(typed); }
      else if (key === "\x7f") line = line.slice(0, -1);
      else if (key >= " ") line += key;
    }
    seen = performance.now();
    sending = sending.then(() => fetch("type", { method: "POST", headers, body: text })).catch(() => {}); // 一個接一個送，順序才不會亂
  }
  terminal.onData((text) => { if (/^[\x20-\x7e\r\x7f]+$/.test(text)) type(text); });

  async function run() {
    $("restart").hidden = true;
    terminal.reset();
    line = "";
    rebooted();
    try {
      const answer = await fetch("run", { method: "POST", headers });
      if (!answer.ok) throw new Error(String(answer.status));
      const reader = answer.body.pipeThrough(new TextDecoderStream()).getReader();
      for (let rest = ""; ;) {
        const { value, done } = await reader.read();
        if (done) break;
        const lines = (rest + value).split("\n");
        rest = lines.pop();
        const found = [];
        for (const one of lines) {
          if (!one) continue;
          const event = JSON.parse(one);
          if (event.kind === "screen") terminal.write(event.text.replace(/\r?\n/g, "\r\n")); else found.push(event);
        }
        if (found.length) { seen = performance.now(); happened(found); }
      }
      terminal.write("\r\n\x1b[?25l（系統停了）");
    } catch {
      terminal.write("\r\n（連不到 make play。它可能已經結束了，請在終端機重新執行。）");
    }
    $("restart").hidden = false;
  }
  $("restart").onclick = run;
  const quiet = () => performance.now() - seen > QUIET_MS;
  setInterval(() => { if (quiet()) quieted(); }, 300);
  setTimeout(run);
  terminal.focus();
  return { type, quiet };
}
