// 核心送出的事件 -> 看得懂的步驟。錄好的案例和自己打的命令走同一條路。

const SHELL = 3, RTC = 1;
const GET_TIME = 1, ALARM = 3, CRASH = 102;
const box = (role) => (role === RTC ? "rtc" : role === SHELL ? "shell" : "root");
const called = (role) => (role === RTC ? "時鐘服務" : "shell");

export function real(us) {
  if (us >= 1e6) return `${(us / 1e6).toFixed(2)} 秒`;
  return `${(us / 1000).toFixed(us < 10000 ? 2 : 0)} 毫秒`;
}

export const newWorld = () => ({
  shell: "idle", rtc: "idle", root: "idle", gen: { [SHELL]: 1, [RTC]: 1 },
  asking: null, epoch: 1, restarts: 0, keyboard: true, clock: true, alarm: "",
});

export function apply(old, e) {
  const w = structuredClone(old);
  switch (e.kind) {
    case "call": w.asking = e; w.shell = "wait"; w.rtc = "busy"; break;
    case "reply": w.asking = null; w.shell = w.rtc = "idle"; break;
    case "timeout": case "peer_died": w.asking = null; w.shell = "idle"; break;
    case "fault": case "dead": w[box(e.role)] = "dead"; break;
    case "irq_off": if (e.role === RTC) w.clock = false; else w.keyboard = false; break;
    case "epoch": w.epoch = e.now; break;
    case "told_root": w.root = "busy"; break;
    case "rebuild": w.gen[e.role] = e.instance; w[box(e.role)] = "new"; w.restarts += 1; break;
    case "ready": w[box(e.role)] = w.root = "idle"; if (e.role === RTC) w.clock = true; else w.keyboard = true; break;
    case "wait_irq": w.rtc = "sleep"; w.alarm = "設好了"; break;
    case "irq": w.rtc = "busy"; w.alarm = "響了"; w.clock = false; break;
    case "irq_on": w.alarm = ""; w.clock = true; break;
    case "late": if (w.rtc === "busy") w.rtc = "idle"; break;
    case "limit": w.root = "stop"; break;
  }
  return w;
}

// 每個方塊下面那行字，和它的顏色。
export function view(w) {
  const doing = { idle: "閒著", busy: "在忙", sleep: "睡著", dead: "死了", new: "準備中" };
  const tone = (state) => ({ dead: "bad", busy: "ask", wait: "ask", sleep: "off", new: "off", stop: "bad" })[state] ?? "";
  return {
    shell: [w.shell === "wait" ? `在等 ${w.asking.token} 號` : `第 ${w.gen[SHELL]} 個，${w.shell === "idle" ? "可打字" : doing[w.shell]}`, tone(w.shell)],
    rtc: [`第 ${w.gen[RTC]} 個，${doing[w.rtc]}`, tone(w.rtc)],
    root: [{ idle: "等消息", busy: "處理中", stop: "不再重開" }[w.root], tone(w.root)],
    door: [w.asking ? `${w.asking.token} 號，最多等 ${w.asking.wait_ms / 1000} 秒` : "沒有人在等", w.asking ? "ask" : ""],
    memory: ["每次讀寫都要過", ""],
    irq: [`鍵盤${w.keyboard ? "開" : "關"}，時鐘${w.clock ? "開" : "關"}`, w.keyboard && w.clock ? "" : "off"],
    watch: [`第 ${w.epoch} 輪，重開 ${w.restarts} 次`, ""],
    keyboard: ["", w.keyboard ? "" : "off"],
    ram: ["", ""],
    clock: [w.alarm ? `鬧鐘${w.alarm}` : "", w.alarm === "響了" ? "ask" : w.clock ? "" : "off"],
  };
}

// 一種事件一條：say 說發生什麼，term 是這一步最該懂的詞，code 是哪幾行程式，show 是怎麼演。
const RULES = {
  call(e, c) {
    const question = { [GET_TIME]: "現在幾點？", [CRASH]: "去讀壞位址", [ALARM]: `${e.arg} 秒後叫我` }[e.op];
    const say = e.op === CRASH
      ? `你打的 crash rtc 也是一張紙條，請時鐘服務去讀一個不屬於它的位址。這是故意留給你弄壞它用的。`
      : e.op === ALARM
        ? `shell 請時鐘服務 ${e.arg} 秒後叫它，但自己只肯等 ${e.wait_ms / 1000} 秒。這個[[timeout|期限]]由核心記著，不是靠 shell 自己數。`
        : c.asked.size > 1
          ? `shell 又問一次現在幾點，這次是 ${e.token} 號。${c.w.gen[RTC] > 1 && c.reborn ? "接這張紙條的是新的時鐘服務，shell 不用知道換過人。" : ""}`
          : `shell 要問時鐘服務現在幾點。它碰不到對方，只能把[[ipc|紙條]]交給核心。核心在紙條上編號：[[token|${e.token} 號]]。`;
    return {
      say, term: e.op === ALARM ? "timeout" : e.op === CRASH ? "" : c.asked.size > 1 ? "" : "ipc", code: e.op === CRASH ? "crash" : "call",
      async show(s) {
        await s.send("shell", "door", `${e.token} 號：${question}`);
        s.set("door", `${e.token} 號，最多等 ${e.wait_ms / 1000} 秒`, "ask");
        s.set("shell", `在等 ${e.token} 號`, "ask");
        await s.send("door", "rtc", `${e.token} 號：${question}`);
      },
    };
  },
  reply(e, c) {
    const took = e.t - c.asked.get(e.token)?.t;
    return {
      say: `時鐘服務回答 ${e.token} 號，核心把答案交給 shell。${took ? `從問到答花了 ${real(took)}。` : ""}`, code: "reply",
      async show(s) {
        await s.send("rtc", "door", `${e.token} 號：答案`, "good");
        await s.send("door", "shell", `${e.token} 號：答案`, "good");
      },
    };
  },
  fault(e) {
    const kernel = e.far >= 0x40000000;
    return {
      say: kernel
        ? `shell 去讀核心住的那塊記憶體。CPU 發現現在是一般程式在執行，[[el|權限]]不夠，不給讀。shell 停在那一行，什麼都沒拿到。`
        : `${called(e.role)}去讀了。CPU 對照[[mmu|記憶體規則]]，這個位址沒有分給它，當場停下來並告訴核心。這種停下來就叫 [[fault|fault]]。`,
      term: kernel ? "el" : "fault", code: kernel ? "peek" : "fault",
      async show(s) {
        await s.refuse(box(e.role), "memory", kernel ? "讀核心的記憶體" : "讀壞位址");
        s.set(box(e.role), "停住了", "bad");
        await s.shake(box(e.role));
      },
    };
  },
  irq_off(e) {
    const clock = e.role === RTC;
    return {
      say: clock
        ? "核心先把時鐘晶片的[[mask|中斷關掉]]。會處理鈴聲的人已經死了，這時鈴再響，只會吵到別人。"
        : "鍵盤歸 shell 管。shell 死了，核心就先把鍵盤的[[mask|中斷關掉]]，等有人接手再開。",
      term: "mask", code: "irq_off",
      async show(s) {
        await s.refuse(clock ? "clock" : "keyboard", "irq", clock ? "叮" : "按鍵");
        s.set("irq", clock ? "鍵盤開，時鐘關" : "鍵盤關，時鐘開", "off");
        await s.flash("irq");
      },
    };
  },
  peer_died(e, c) {
    return {
      say: `shell 還在等 ${e.token} 號。核心馬上告訴它：[[peer|對方死了]]，不用等了。離出錯只過了 ${real(e.t - c.faultAt)}。`,
      term: "peer", code: "peer_died",
      show: (s) => s.send("door", "shell", `${e.token} 號：對方死了`, "bad"),
    };
  },
  epoch: (e) => ({
    say: `核心把時鐘服務的[[epoch|輪次]]從第 ${e.now - 1} 輪改成第 ${e.now} 輪。上一輪的紙條從這一刻起全部作廢。`,
    term: "epoch", code: "epoch",
    async show(s, c) { s.set("watch", `第 ${e.now} 輪，重開 ${c.w.restarts} 次`, "ask"); await s.flash("watch"); await s.wait(500); },
  }),
  dead: () => null, // 和下一件事「通知 root」一起講
  told_root: (e) => ({
    say: `核心把死訊交給 [[root|root]]。核心只管記下來和通知，要不要救，是 root 決定的。`,
    term: "root", code: "told_root",
    show: (s) => s.send("watch", "root", `${box(e.role)} 死了`, "bad"),
  }),
  rebuild: (e) => ({
    say: `root 說重開。核心把那塊記憶體清乾淨，放進一份全新的${e.role === RTC ? "時鐘服務" : " shell"}，這是第 ${e.instance} 個。上一個記得的東西全部不見。`,
    code: "rebuild",
    async show(s) {
      await s.send("root", "watch", `重開 ${box(e.role)}`);
      await s.renew(box(e.role), `第 ${e.instance} 個，準備中`);
    },
  }),
  late(e, c) {
    const check = c.reborn && e.token === 1 && c.w.rtc === "new";
    return {
      say: check
        ? "新的時鐘服務上工前先做一個檢查：故意拿早就結束的 [[token|1 號]]去回答。核心對了號碼和[[epoch|輪次]]，退回。舊答案混不進來，它才開始工作。"
        : `時鐘服務現在才回答 [[token|${e.token} 號]]，可是 ${e.token} 號早就過期了。核心退回去，shell 不會收到一個自己已經不要的答案。`,
      term: "token", code: check ? "old" : "late",
      show: (s) => s.refuse("rtc", "door", `${e.token} 號：答案`),
    };
  },
  denied: () => ({
    say: "新的 shell 開工前也做一個檢查：自己去叫核心重開別人。核心查它有哪些[[rights|權利]]，只有「留話給 root」，沒有「重開」，拒絕。",
    code: "denied",
    show: (s) => s.refuse("shell", "watch", "重開 rtc"),
  }),
  ready(e) {
    const clock = e.role === RTC;
    return {
      say: `${clock ? "時鐘服務" : "新的 shell "}說準備好了，核心把${clock ? "時鐘" : "鍵盤"}的中斷打開。${e.took_us ? `從死掉到能用，一共 ${real(e.took_us)}。` : ""}${clock ? "" : "你又可以打字了。"}`,
      code: "ready",
      async show(s) {
        await s.send(box(e.role), "irq", "準備好了", "good");
        await s.send("irq", clock ? "clock" : "keyboard", "打開", "good");
      },
    };
  },
  wait_irq: () => ({
    say: "時鐘服務在時鐘晶片上設好鬧鐘，然後睡覺。它不用一直去看時間，到了晶片會用[[irq|中斷]]叫它。",
    term: "irq", code: "wait_irq",
    async show(s) { await s.send("rtc", "clock", "到了叫我"); s.set("rtc", "睡著", "off"); s.set("clock", "鬧鐘設好了", ""); await s.wait(500); },
  }),
  timeout: (e, c) => ({
    say: `${c.asked.get(e.token) ? `${c.asked.get(e.token).wait_ms / 1000} 秒到了，` : ""}時鐘服務還在睡。核心告訴 shell：[[timeout|時間到]]，沒有答案。shell 可以去做別的事了，時鐘服務還不知道這件事。`,
    term: "timeout", code: "timeout",
    async show(s) { s.set("door", `${e.token} 號，過期`, "bad"); await s.shake("door"); await s.send("door", "shell", `${e.token} 號：時間到`, "bad"); },
  }),
  irq: () => ({
    say: "鬧鐘響了。時鐘晶片發出[[irq|中斷]]，核心放下手上的事，叫醒時鐘服務。",
    term: "irq", code: "irq",
    async show(s) { s.set("clock", "鬧鐘響了", "ask"); await s.shake("clock"); await s.send("clock", "irq", "叮"); await s.send("irq", "rtc", "起來"); },
  }),
  irq_on: () => ({
    say: "時鐘服務按掉鬧鐘，跟核心說處理完了。響的那一刻核心先關了這個中斷，現在才重新打開，所以同一聲鈴不會處理兩次。",
    code: "irq_on",
    async show(s) { await s.send("rtc", "clock", "按掉"); await s.send("rtc", "irq", "處理完了", "good"); },
  }),
  limit: (e) => ({
    say: `root 又來請核心重開。已經重開 ${e.restarts} 次，到了[[limit|上限]]，核心不答應，root 也不再試。`,
    term: "limit", code: "limit",
    show: (s) => s.refuse("root", "watch", "重開 rtc"),
  }),
  nobody: (e, c) => c.nobody++ ? null : ({
    say: "shell 再問現在幾點。核心不用等，直接說[[peer|對方不在]]。時鐘服務沒了，shell 還活著，你還能打字。",
    term: "peer", code: "nobody",
    async show(s) { await s.send("shell", "door", "現在幾點？"); await s.send("door", "shell", "對方不在", "bad"); },
  }),
  many: (e, c) => ({
    say: `弄當、關中斷、通知、重開，和第一個案例一樣，連續 ${e.count} 次。真的跑完花了 ${real(e.took)}，這裡快轉。`,
    code: "rebuild",
    async show(s) {
      const from = c.w.restarts;
      for (let n = 0; n <= 32; n++) {
        const now = Math.round(from + (e.count * n) / 32);
        s.set("watch", `第 ${now + 1} 輪，重開 ${now} 次`, "ask");
        s.set("rtc", n % 2 ? `第 ${now} 個，死了` : `第 ${now + 1} 個，閒著`, n % 2 ? "bad" : "");
        await s.wait(110);
      }
    },
  }),
};

// shell 做事之前會先問一次時間，確定時鐘服務在。設鬧鐘和一直弄當這兩件事不畫那幾次。
// 弄當很多次時，前面的合成一步快轉，只演最後一次。
function fold(events) {
  const calls = (op) => events.flatMap((e, index) => (e.kind === "call" && e.op === op ? [index] : []));
  const crashes = calls(CRASH), alarms = calls(ALARM);
  if (alarms.length) return events.slice(alarms[0]);
  if (crashes.length < 5) return events;
  const from = crashes[0], to = crashes.at(-1), inside = events.slice(from, to);
  const many = { t: events[from].t, kind: "many", inside, count: inside.filter((e) => e.kind === "rebuild").length, took: events[to].t - events[from].t };
  return [many, ...events.slice(to)];
}

export function steps(events, world = newWorld()) {
  const c = { w: world, asked: new Map(), faultAt: 0, reborn: false, nobody: 0 }, list = [];
  const shown = fold(events);
  for (const e of shown) {
    const before = c.w;
    if (e.kind === "call") c.asked.set(e.token, e);
    if (e.kind === "fault") c.faultAt = e.t;
    if (e.kind === "rebuild" && e.role === RTC) c.reborn = true;
    const step = RULES[e.kind]?.(e, { ...c, w: before });
    if (e.kind === "nobody") c.nobody++;
    c.w = (e.inside ?? [e]).reduce(apply, before);
    if (step) list.push({ kind: e.kind, role: e.role, since: e.t - shown[0].t, before, after: c.w, ...step, show: (s) => step.show(s, { w: before }) });
  }
  return list;
}

// 四個案例：開場、猜一次、收尾。
export const CASES = {
  crash: {
    title: "弄當時鐘服務", command: "crash rtc",
    intro: "你打一行字，時鐘服務就當掉。看核心怎麼收拾、誰把它重開。手機的藍牙自己關掉又回來、伺服器上的服務半夜當掉又自動重開，用的都是這套做法。",
    guess: { before: "peer_died", ask: "shell 還在等時鐘服務的答案，可是時鐘服務已經死了。你猜 shell 會怎樣？", options: ["跟著當掉", "一直等下去", "馬上知道對方死了"], answer: 2 },
    end: "時鐘服務死了一次又回來，shell 和 root 從頭到尾沒有停。",
  },
  peek: {
    title: "偷看核心的記憶體", command: "peek kernel",
    intro: "shell 是你正在打字的一般程式，這次叫它去讀核心住的地方。Linux 上程式突然結束，只留下一句 Segmentation fault，就是同一種事。",
    guess: { before: "rebuild", ask: "shell 死了，沒有人讀你的鍵盤。你猜接下來要怎麼辦？", options: ["整台重新開機", "root 重開一個 shell"], answer: 1 },
    end: "死的只有 shell 自己。它一個字都沒讀到，核心和時鐘服務不受影響。",
  },
  alarm: {
    title: "只肯等一秒", command: "alarm 3 1",
    intro: "請時鐘服務 3 秒後叫你，但你只肯等 1 秒。瀏覽器連不上網站，等一陣子就跳出「連線逾時」，也是這樣做的。",
    guess: { before: "late", ask: "時鐘服務過了 3 秒才回答，shell 早就不等了。你猜這個答案會去哪裡？", options: ["還是交給 shell", "核心退回去", "先存著，下次再給"], answer: 1 },
    end: "一張紙條只會結束一次：收到答案，或是時間到。晚到的答案會被退回。",
  },
  forever: {
    title: "一直弄當，弄到沒人救", command: "crash rtc forever",
    intro: "時鐘服務每次一重開，就再弄當一次。伺服器上的服務設定寫錯、一開就死，管理程式試了幾次也會放棄。看 root 什麼時候停手。",
    guess: { before: "limit", ask: "時鐘服務又死了，前面已經重開過很多次。你猜 root 會怎樣？", options: ["繼續重開，總有一次會好", "不再重開，其他程式照常跑"], answer: 1 },
    end: "時鐘服務最後沒救回來，但系統還在，你還可以打字。",
  },
};
