// 一個小舞台：幾個有名字的方塊，訊息在方塊之間走。
// 動畫用瀏覽器內建的 Web Animations，暫停和中斷也交給它。

const NS = "http://www.w3.org/2000/svg";
const calm = matchMedia("(prefers-reduced-motion: reduce)");

function draw(name, attributes, parent) {
  const element = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  parent.append(element);
  return element;
}
// 中文字算一格寬，英文和數字大約半格。
const width = (text, size) => [...text].reduce((sum, c) => sum + (c.charCodeAt(0) > 255 ? 1 : 0.58), 0) * size;
const centre = (box) => [box.x + box.w / 2, box.y + box.h / 2];
// 從方塊中心往目標走，走到自己的邊外一點點，紙條停在那裡才不會蓋住字。
function edge(box, [tx, ty], gap) {
  const [cx, cy] = centre(box), dx = tx - cx, dy = ty - cy;
  const scale = Math.min(dx ? (box.w / 2 + (dy ? gap : 0)) / Math.abs(dx) : Infinity, dy ? (box.h / 2 + gap) / Math.abs(dy) : Infinity, 0.5);
  return [cx + dx * scale, cy + dy * scale];
}

export class Stage {
  constructor(svg, boxes, size) {
    this.svg = svg;
    this.boxes = boxes;
    this.size = size;
    this.lines = draw("g", {}, svg);
    this.notes = draw("g", {}, svg);
    this.top = draw("g", {}, svg);
    this.clock = draw("g", {}, svg);
    for (const box of Object.values(boxes)) {
      box.note = draw("text", { x: box.x + box.w / 2, y: box.y + box.h - size * 0.85, class: "note", "font-size": size }, this.notes);
    }
  }

  // D2 把名字編成 base64 放在 class 裡。
  static fromDiagram(outer, size) {
    const svg = outer.querySelector("svg"), boxes = {};
    for (const group of svg.querySelectorAll("g.box, g.core, g.part")) {
      const rect = group.querySelector("rect"), name = atob(group.classList[0]).split(".").at(-1);
      const [x, y, w, h] = ["x", "y", "width", "height"].map((key) => Number(rect.getAttribute(key)));
      boxes[name] = { x, y, w, h, group };
    }
    return new Stage(svg, boxes, size);
  }

  // 名詞的小舞台：[欄, 列, 名字]，最多三欄兩列。
  static fromActors(svg, actors) {
    const boxes = {};
    const rows = Math.max(...Object.values(actors).map(([, row]) => row));
    svg.setAttribute("viewBox", `0 0 420 ${120 + rows * 96}`);
    for (const [name, [column, row, label]] of Object.entries(actors)) {
      const box = { x: 4 + column * 144, y: 4 + row * 136, w: 124, h: 72 };
      box.group = draw("g", { class: "box" }, svg);
      draw("rect", { x: box.x, y: box.y, width: box.w, height: box.h, rx: 3 }, box.group);
      draw("text", { x: box.x + box.w / 2, y: box.y + 25, class: "label", "font-size": 17 }, box.group).textContent = label;
      boxes[name] = box;
    }
    return new Stage(svg, boxes, 14);
  }

  set(name, note = "", tone = "") {
    const box = this.boxes[name];
    box.note.textContent = note;
    for (const element of [box.group, box.note]) {
      if (tone) element.dataset.tone = tone; else delete element.dataset.tone;
    }
  }
  paint(view) {
    this.top.replaceChildren();
    this.lines.replaceChildren();
    for (const [name, [note, tone]] of Object.entries(view)) this.set(name, note, tone);
  }

  async run(element, frames, duration, easing = "ease-in-out") {
    await element.animate(frames, { duration: calm.matches ? 1 : duration, easing, fill: "forwards" }).finished;
  }
  // 不動任何東西的動畫：等待也就能跟著暫停、中斷。
  async wait(ms) { await this.clock.animate([], { duration: ms }).finished; }

  pill(text, tone) {
    const group = draw("g", { class: "pill", "data-tone": tone }, this.top), size = this.size;
    const w = width(text, size) + size * 1.2, h = size * 1.75;
    draw("rect", { x: -w / 2, y: -h / 2, width: w, height: h, rx: 2 }, group);
    draw("text", { x: 0, y: size * 0.36, "font-size": size }, group).textContent = text;
    group.half = w / 2;
    return group;
  }
  path(from, to, tone) {
    const a = this.boxes[from], b = this.boxes[to];
    if (Math.abs(a.y - b.y) < a.h / 2) return this.lane(a, b, tone);
    const gap = this.size, [x1, y1] = edge(a, centre(b), gap), [x2, y2] = edge(b, centre(a), gap);
    draw("line", { x1, y1, x2, y2, class: "path", "data-tone": tone }, this.lines);
    return [[x1, y1], [x2, y2]];
  }
  // 同一排的方塊挨得很近，紙條走它們下面的空道。
  lane(a, b, tone) {
    const y = a.y + a.h + this.size * 1.7, [x1] = centre(a), [x2] = centre(b);
    draw("path", { d: `M${x1},${a.y + a.h}V${y}H${x2}V${b.y + b.h}`, class: "path", "data-tone": tone }, this.lines);
    return [[x1, y], [x2, y]];
  }
  // 字不要跑出畫面。
  keep([x, y], half) {
    const all = Object.values(this.boxes), right = Math.max(...all.map((box) => box.x + box.w));
    return `translate(${Math.min(Math.max(x, half), right - half)}px, ${y}px)`;
  }

  async send(from, to, text, tone = "ask") {
    const [start, end] = this.path(from, to, tone), pill = this.pill(text, tone);
    const a = this.keep(start, pill.half), b = this.keep(end, pill.half);
    await this.run(pill, [{ transform: a, opacity: 0 }, { transform: a, opacity: 1, offset: 0.12 }, { transform: a, offset: 0.3 }, { transform: b, opacity: 1 }], 1150);
    pill.remove();
    this.lines.replaceChildren();
    await this.flash(to);
  }
  // 送到門口被擋：停住、打叉、掉下去。
  async refuse(from, to, text) {
    const [start, end] = this.path(from, to, "bad"), pill = this.pill(text, "ask");
    const a = this.keep(start, pill.half), b = this.keep(end, pill.half);
    await this.run(pill, [{ transform: a, opacity: 0 }, { transform: a, opacity: 1, offset: 0.15 }, { transform: b, opacity: 1 }], 950);
    pill.dataset.tone = "bad";
    const size = this.size, side = pill.half + size * 1.1, r = size * 0.6;
    const cross = draw("path", { class: "cross", d: `M${side - r},${-r}L${side + r},${r}M${side + r},${-r}L${side - r},${r}` }, pill);
    void this.shake(to).catch(() => {});
    await this.run(cross, [{ opacity: 0 }, { opacity: 1 }], 160);
    await this.wait(650);
    await this.run(pill, [{ transform: b, opacity: 1 }, { transform: `${b} translate(0, ${size * 2.5}px) rotate(9deg)`, opacity: 0 }], 520, "ease-in");
    pill.remove();
    this.lines.replaceChildren();
  }
  async flash(name) {
    await this.run(this.boxes[name].group, [{ opacity: 1 }, { opacity: 0.45 }, { opacity: 1 }], 260);
  }
  async shake(name) {
    const at = (x) => ({ transform: `translateX(${x}px)` });
    await this.run(this.boxes[name].group, [at(0), at(-7), at(7), at(-5), at(5), at(0)], 420);
  }
  // 舊的清掉，再放一份新的進來。
  async renew(name, note) {
    const { group } = this.boxes[name];
    await this.run(group, [{ opacity: 1 }, { opacity: 0.08 }], 450);
    this.set(name, note, "");
    await this.run(group, [{ opacity: 0.08 }, { opacity: 1 }], 650);
  }

  all() { return this.svg.getAnimations({ subtree: true }); }
  pause() { for (const one of this.all()) one.pause(); }
  resume() { for (const one of this.all()) one.play(); }
  // cancel 會讓等在那裡的 await 丟出 AbortError，正在演的那一步就此結束。
  stop() {
    for (const one of this.all()) one.cancel();
    this.top.replaceChildren();
    this.lines.replaceChildren();
  }
}
export const aborted = (error) => error?.name === "AbortError";
