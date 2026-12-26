import { Stage, aborted } from "./stage.js";
import { CASES, steps, view, newWorld, apply, real } from "./explain.js";
import { ANIMATED, OTHERS } from "./terms.js";

const $ = (id) => document.getElementById(id);
const make = (tag, properties = {}, ...children) => {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children);
  return element;
};
const get = async (path, kind) => {
  const answer = await fetch(path);
  if (!answer.ok) throw new Error(`${path}: ${answer.status}`);
  return answer[kind]();
};
const small = matchMedia("(max-width: 860px)");

const [cases, code] = await Promise.all([get("data/cases.json", "json"), get("data/code.json", "json")]);
let stage;
async function drawDiagram() {
  $("diagram").innerHTML = await get(small.matches ? "diagram/phone.svg" : "diagram/computer.svg", "text"); // 自己產生的檔案
  stage = Stage.fromDiagram($("diagram"), small.matches ? 20 : 17);
}
await drawDiagram();

/* ---- 名詞 ---- */

const meaning = (is, when, example) => {
  const rows = [["是什麼", is], ["什麼時候碰到", when], ...(example ? [["例子", example]] : [])];
  return make("dl", { className: "meaning" }, ...rows.map(([name, text]) => make("div", {}, make("dt", { textContent: name }), make("dd", { textContent: text }))));
};
const plainWords = new Map(OTHERS.flatMap(([, words]) => words.map((word) => [word[0], word])));

async function act(half, actors, script) {
  const svg = half.querySelector("svg"), caption = half.querySelector("p");
  half.stage?.stop();
  svg.replaceChildren();
  const here = half.stage = Stage.fromActors(svg, actors);
  caption.textContent = "";
  for (const [what, a, b, c, d] of script) {
    if (half.stage !== here) return;
    if (what === "say") { caption.textContent = a; await here.wait(900); }
    if (what === "send") await here.send(a, b, c, d);
    if (what === "no") await here.refuse(a, b, c);
    if (what === "set") { here.set(a, b, c); await here.wait(350); }
    if (what === "shake") await here.shake(a);
    if (what === "wait") await here.wait(a);
  }
}
const halves = [...$("pair").children];
const quietly = (promise) => promise.catch((error) => { if (!aborted(error)) throw error; });

function openTerm(id) {
  const term = ANIMATED[id];
  pause();
  $("term-name").replaceChildren(term.name, make("small", { textContent: term.formal }));
  $("term-is").textContent = term.is;
  $("term-when").textContent = `什麼時候會碰到：${term.when}`;
  const scripts = [term.without, term.with];
  halves.forEach((half, index) => {
    half.querySelector("p").textContent = "";
    half.stage?.stop();
    half.querySelector("svg").replaceChildren();
    half.stage = Stage.fromActors(half.querySelector("svg"), term.actors);
    half.querySelector("button").onclick = () => quietly(act(half, term.actors, scripts[index]));
  });
  if (!$("term").open) $("term").showModal();
  quietly((async () => {
    await act(halves[0], term.actors, term.without);
    await halves[0].stage.wait(700);
    halves[1].scrollIntoView({ block: "nearest", behavior: "smooth" });
    await act(halves[1], term.actors, term.with);
  })());
}
$("term").addEventListener("close", () => halves.forEach((half) => half.stage?.stop()));

function openHint(button, name) {
  const [title, is, when, example] = plainWords.get(name);
  $("hint").replaceChildren(make("h3", { textContent: title }), meaning(is, when, example));
  $("hint").showPopover();
  const at = button.getBoundingClientRect(), own = $("hint").getBoundingClientRect();
  $("hint").style.left = `${Math.max(12, Math.min(at.left, innerWidth - own.width - 12))}px`;
  $("hint").style.top = `${at.bottom + own.height + 12 < innerHeight ? at.bottom + 6 : Math.max(12, at.top - own.height - 6)}px`;
}
const WORDS = { rights: "權利（rights）" }; // 案例裡提到、沒有動畫的詞

// 句子裡的 [[id|字]] 變成可以點的詞。
function sentence(text) {
  const line = make("p");
  for (const part of text.split(/(\[\[.*?\]\][，。、：）]?)/)) { // 標點跟著前面的詞，不要自己掉到下一行
    const found = /^\[\[(.+?)\|(.+)\]\](.?)$/.exec(part);
    if (!found) { line.append(part); continue; }
    const button = make("button", { type: "button", className: "word", textContent: found[2] });
    button.onclick = () => (ANIMATED[found[1]] ? openTerm(found[1]) : openHint(button, WORDS[found[1]]));
    line.append(make("span", { className: "keep" }, button, found[3]));
  }
  return line;
}

for (const [id, term] of Object.entries(ANIMATED)) {
  $("animated").append(make("li", {}, make("button", { type: "button", onclick: () => openTerm(id) }, term.name, make("small", { textContent: term.formal }))));
}
for (const [group, words] of OTHERS) {
  $("others").append(make("section", {}, make("h3", { textContent: group }),
    ...words.map(([name, ...rest]) => make("details", {}, make("summary", { textContent: name }), meaning(...rest)))));
}

/* ---- 播放 ---- */

let id = "crash", list = [], at = -1, playing = false, turn = 0, codeOpen = false, live = null, world = newWorld();
let guessed = null, asking = false; // 猜過的答案，null 是還沒猜；asking 是題目正在畫面上

const last = () => at >= list.length;           // 收尾那一頁
const start = () => list[0]?.before ?? world;

function buttons() {
  $("back").disabled = at < 0;
  $("next").disabled = last() || (!list.length && !!live);
  $("play").disabled = asking;
  $("play").textContent = at < 0 ? (live ? "替我打這一行" : "開始") : last() ? (live ? "再看一次" : "從頭再看") : playing ? "暫停" : "繼續";
  $("seek").max = list.length + 1;
  $("seek").value = at + 1;
  $("seek").disabled = !list.length;
}
function pause() {
  playing = false;
  stage.pause();
  buttons();
}
function showCode(step) {
  const lines = step && code[step.code];
  $("code").hidden = !(codeOpen && lines);
  if (lines) $("code").textContent = `${lines.file}，第 ${lines.line} 行起\n\n${lines.text}`;
}

function openingPage() {
  const one = CASES[id];
  if (one) $("command").textContent = one.command;
  $("where").textContent = "";
  $("say").replaceChildren(sentence(one?.intro ?? "這是你自己打的命令。"));
  $("extra").replaceChildren();
  showCode(null);
  stage.paint(view(start()));
}
function closingPage() {
  const one = CASES[id], ids = Object.keys(CASES), following = ids[ids.indexOf(id) + 1];
  const took = list.at(-1)?.since ?? 0;
  $("where").textContent = took ? `從頭到尾，真的花了 ${real(took)}` : "";
  $("say").replaceChildren(sentence(one?.end ?? "這一行做完了。"));
  $("extra").replaceChildren();
  if (!live) $("extra").append(make("p", { textContent: "螢幕上印出：" }), make("pre", { textContent: cases[id].screen }));
  if (one && following) $("extra").append(make("button", { type: "button", className: "main", textContent: `下一件：${CASES[following].title}`, onclick: () => choose(following, !live) }));
  showCode(null);
  stage.paint(view(list.at(-1)?.after ?? world));
}
function ask(guess, go) {
  asking = true;
  $("panel").classList.add("asking");
  buttons();
  $("where").textContent = `第 ${at + 1} 步之前，先猜一下`;
  $("say").replaceChildren(sentence(guess.ask));
  const answer = (choice) => { guessed = choice; void go(); };
  $("extra").replaceChildren(...guess.options.map((text, index) => make("button", { type: "button", className: "choice", textContent: text, onclick: () => answer(index) })),
    make("button", { type: "button", textContent: "不猜，直接看", onclick: () => answer(-1) }));
  showCode(null);
}

async function show(index, animate = true) {
  const mine = ++turn;
  stage.stop();
  asking = false;
  $("panel").classList.remove("asking");
  at = Math.max(-1, Math.min(index, list.length));
  buttons();
  if (at < 0) return openingPage();
  if (last()) { playing = false; buttons(); return closingPage(); }
  const step = list[at], guess = CASES[id]?.guess;
  $("command").textContent = CASES[id]?.command ?? $("command").textContent;
  stage.paint(view(step.before));
  const here = guess?.before === step.kind;
  if (here && guessed === null) return ask(guess, () => show(at));
  $("where").textContent = `第 ${at + 1} 步，共 ${list.length} 步　開始後 ${real(step.since)}`;
  $("say").replaceChildren();
  if (here && guessed >= 0) $("say").append(make("p", { className: "verdict", textContent: `你猜「${guess.options[guessed]}」，${guessed === guess.answer ? "猜對了。" : "不是這樣。"}` }));
  $("say").append(sentence(step.say));
  $("extra").replaceChildren();
  if (step.term) $("extra").append(make("button", { type: "button", textContent: `沒有「${ANIMATED[step.term].name}」會怎樣`, onclick: () => openTerm(step.term) }));
  if (code[step.code]) $("extra").append(make("button", { type: "button", textContent: codeOpen ? "收起程式碼" : "看程式碼", onclick: (event) => { codeOpen = !codeOpen; event.target.textContent = codeOpen ? "收起程式碼" : "看程式碼"; showCode(step); } }));
  showCode(step);
  try {
    if (animate) await step.show(stage);
    if (mine !== turn) return;
    stage.paint(view(step.after));
    if (!playing) return;
    await stage.wait(900 + step.say.length * 55); // 留時間把句子讀完
    if (mine !== turn) return;
    if (live && at + 1 >= list.length && !live.quiet()) { waiting = true; return; } // 還在發生，等下一件事
    void show(at + 1);
  } catch (error) {
    if (!aborted(error)) throw error;
  }
}
let waiting = false;

function choose(next, begin = false) {
  id = next;
  guessed = null;
  playing = false;
  waiting = false;
  for (const button of $("cases").children) button.setAttribute("aria-pressed", String(button.dataset.id === id));
  list = live ? [] : steps(cases[id].events);
  void show(-1);
  if (begin) press();
}
function press() {
  if (small.matches && (at < 0 || last())) $("lab").scrollIntoView({ behavior: "smooth" });
  if (at < 0 && live) return live.type(`${$("command").textContent}\r`);
  if (at < 0 || last()) { playing = true; guessed = null; return void show(0); }
  if (playing) return pause();
  playing = true;
  buttons();
  if (stage.all().some((one) => one.playState === "paused")) stage.resume(); else void show(at + 1);
}
$("play").onclick = press;
$("next").onclick = () => { playing = false; if (asking) { guessed = -1; void show(at); } else void show(at + 1); };
$("back").onclick = () => { playing = false; void show(at - 1); };
$("seek").oninput = () => { playing = false; void show(Number($("seek").value) - 1, false); };
addEventListener("keydown", (event) => {
  if ($("term").open || event.target.closest?.("#terminal, input, summary")) return;
  if (event.key === "ArrowRight") $("next").click();
  if (event.key === "ArrowLeft") $("back").click();
});
small.addEventListener("change", async () => { await drawDiagram(); void show(at, false); });

Object.entries(CASES).forEach(([key, one], index) => {
  $("cases").append(make("button", { type: "button", onclick: () => choose(key) }, `${index + 1}. ${one.title}`, make("code", { textContent: one.command })));
  $("cases").lastChild.dataset.id = key;
});

/* ---- 接到真的 micro-os：make play 打開的網頁才有 ---- */

const pass = /^#play=([\w-]+)$/.exec(location.hash)?.[1];
if (pass) {
  const { connect } = await import("./live.js");
  document.body.classList.add("live");
  let events = [], base = world, begin = 0;
  live = await connect(pass, {
    entered(line) {                     // 按下 Enter：上一行演到哪裡都收起來，從這一行重新開始
      base = world;
      events = [];
      list = [];
      id = Object.keys(CASES).find((key) => CASES[key].command === line) ?? "";
      for (const button of $("cases").children) button.setAttribute("aria-pressed", String(button.dataset.id === id));
      guessed = null;
      playing = waiting = true;
      turn++;
      at = 0;
      stage.stop();
      $("command").textContent = line;
      $("where").textContent = "";
      $("say").replaceChildren();
      $("extra").replaceChildren();
      buttons();
    },
    happened(found) {
      world = found.reduce(apply, world);
      events.push(...found);
      if (!waiting && at < 0) return;
      if (id === "forever" && !events.some((e) => e.kind === "limit")) { // 前面要合成一步，等它真的跑完
        $("say").replaceChildren(sentence("現在真的在弄當它，一次接一次，大約 4 秒。跑完再演給你看。"));
        return;
      }
      list = steps(events, base);
      buttons();
      clearTimeout(begin);
      begin = setTimeout(() => { if (waiting && playing && list.length > at) { waiting = false; void show(at); } }, 250); // 一起發生的事收齊了再演
    },
    quieted() {
      if (!waiting || !playing) return;
      waiting = playing = false;
      if (list.length) return void show(list.length);
      $("say").replaceChildren(sentence("這一行沒有請別人做事，也沒有東西死掉，圖上沒有要演的。"));
      buttons();
    },
    rebooted() { world = newWorld(); choose(id || "crash"); },
  });
}
choose(id);
