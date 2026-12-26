// 名詞。ANIMATED 每個都有兩段：沒有它（示意，沒有真的跑過）、有它（micro-os 真的這樣做）。
// 動作：say 旁白、send 送過去、no 被擋、set 改狀態、shake 晃一下、wait 等。

export const ANIMATED = {
  ipc: {
    name: "紙條", formal: "IPC，行程間通訊",
    is: "程式之間不能直接碰對方，只能請核心轉交紙條。問題和答案都走這條路。",
    when: "一個程式需要別人手上的東西時。手機 App 想知道你在哪裡，是傳紙條問定位服務，不是自己去開 GPS。",
    actors: { shell: [0, 0, "shell"], rtc: [2, 0, "rtc"], core: [1, 0, "核心"], clock: [1, 1, "時鐘晶片"] },
    without: [
      ["say", "兩個程式都能直接寫時鐘晶片。"], ["send", "shell", "clock", "3 秒後響"], ["set", "clock", "3 秒後響"],
      ["say", "後寫的把先寫的蓋掉，shell 完全不知道。"], ["send", "rtc", "clock", "1 分鐘後響"], ["set", "clock", "1 分鐘後響", "bad"], ["set", "shell", "怎麼還沒響？", "bad"],
    ],
    with: [
      ["say", "只有 rtc 碰得到晶片。shell 要傳紙條。"], ["send", "shell", "core", "3 秒後叫我"], ["send", "core", "rtc", "3 秒後叫我"],
      ["say", "rtc 一次處理一張，不會互相蓋掉。"], ["send", "rtc", "clock", "3 秒後響"], ["set", "clock", "3 秒後響", "good"], ["set", "shell", "等通知", "good"],
    ],
  },
  token: {
    name: "號碼", formal: "token",
    is: "每張紙條一個不重複的號碼。答案上要寫同一個號碼，核心才收；結束過的號碼就作廢。",
    when: "答案可能遲到的時候。你在網頁上連按兩次查詢，第一次的結果比第二次晚到，沒有號碼就會蓋掉新的結果。",
    actors: { shell: [0, 0, "shell"], core: [1, 0, "核心"], rtc: [2, 0, "rtc"] },
    without: [
      ["say", "shell 請 rtc 叫它，等不到就放棄了。"], ["send", "shell", "core", "3 秒後叫我"], ["send", "core", "rtc", "3 秒後叫我"], ["set", "shell", "不等了"],
      ["say", "它改問現在幾點，這時舊的答案才到。"], ["send", "shell", "core", "現在幾點？"], ["send", "rtc", "core", "時間到了！"], ["send", "core", "shell", "時間到了！"],
      ["set", "shell", "現在是「到了」點？", "bad"], ["say", "舊問題的答案，被當成新問題的答案。"],
    ],
    with: [
      ["say", "叫我這張是 3 號，過期就作廢。"], ["send", "shell", "core", "3 號：3 秒後叫我"], ["send", "core", "rtc", "3 號：3 秒後叫我"], ["set", "shell", "不等了"], ["set", "core", "3 號作廢"],
      ["say", "遲到的 3 號被退回。"], ["no", "rtc", "core", "3 號：時間到了"],
      ["say", "再問的是 4 號，收到的也是 4 號。"], ["send", "shell", "core", "4 號：幾點？"], ["send", "core", "rtc", "4 號：幾點？"], ["send", "rtc", "core", "4 號：11 點", "good"], ["send", "core", "shell", "4 號：11 點", "good"], ["set", "shell", "11 點", "good"],
    ],
  },
  timeout: {
    name: "期限", formal: "timeout，逾時",
    is: "等別人的時候，先說好最多等多久。時間到了核心就叫醒你，不管對方有沒有回答。",
    when: "對方可能很慢，或根本不會回的時候。瀏覽器的「連線逾時」、提款機太久沒按就退卡，都是。",
    actors: { shell: [0, 0, "shell"], core: [1, 0, "核心"], rtc: [2, 0, "rtc"] },
    without: [
      ["send", "shell", "core", "叫我"], ["send", "core", "rtc", "叫我"], ["set", "shell", "等……", "ask"], ["set", "rtc", "卡住了", "bad"],
      ["say", "rtc 卡住了。shell 沒說最多等多久。"], ["wait", 700], ["set", "shell", "等 1 分鐘了", "ask"], ["wait", 700], ["set", "shell", "等 1 小時了", "bad"], ["wait", 700],
      ["say", "shell 一直等，你打什麼字都沒有反應。"],
    ],
    with: [
      ["send", "shell", "core", "叫我，只等 1 秒"], ["set", "core", "倒數 1 秒", "ask"], ["send", "core", "rtc", "叫我"], ["set", "shell", "等……", "ask"], ["set", "rtc", "卡住了", "bad"],
      ["say", "核心替 shell 記著時間。"], ["wait", 900], ["send", "core", "shell", "時間到", "bad"], ["set", "core", ""], ["set", "shell", "可以打字", "good"],
      ["say", "rtc 還是卡住，但 shell 已經回來工作。"],
    ],
  },
  peer: {
    name: "對方死了", formal: "E_PEER_DIED",
    is: "你在等的那個程式死掉時，核心馬上通知你，不用等到期限。",
    when: "問到一半，對方當掉的時候。講電話對方斷線，聽到嘟嘟聲就知道不用再等，就是這個聲音。",
    actors: { shell: [0, 0, "shell"], core: [1, 0, "核心"], rtc: [2, 0, "rtc"] },
    without: [
      ["send", "shell", "core", "幾點？只等 10 秒"], ["send", "core", "rtc", "幾點？"], ["set", "rtc", "死了", "bad"], ["shake", "rtc"],
      ["say", "rtc 死了，沒有人告訴 shell。"], ["set", "shell", "等 3 秒了", "ask"], ["wait", 700], ["set", "shell", "等 7 秒了", "ask"], ["wait", 700], ["set", "shell", "等滿 10 秒", "bad"],
      ["say", "10 秒全部白等。"],
    ],
    with: [
      ["send", "shell", "core", "幾點？只等 10 秒"], ["send", "core", "rtc", "幾點？"], ["set", "rtc", "死了", "bad"], ["shake", "rtc"],
      ["send", "core", "shell", "對方死了", "bad"], ["set", "shell", "可以打字", "good"], ["say", "錄到的那一次，不到 1 毫秒就通知了。"],
    ],
  },
  fault: {
    name: "fault", formal: "一種例外（exception）",
    is: "程式做了不允許的事，CPU 在那一行當場停下來，把控制權交給核心。",
    when: "程式讀寫不屬於它的位址、用到壞掉的指標時。你看到的 Segmentation fault，就是核心收到 fault 以後做的處理。",
    actors: { shell: [0, 0, "shell"], rtc: [2, 0, "rtc"], core: [1, 1, "核心"] },
    without: [
      ["say", "rtc 讀錯位址，CPU 沒有停，給了它一個亂數。"], ["set", "rtc", "讀到 87", "ask"], ["wait", 700], ["send", "rtc", "shell", "現在 87 點"],
      ["set", "shell", "現在 87 點", "bad"], ["say", "錯誤一路傳出去，很久以後才有人覺得奇怪。"],
    ],
    with: [
      ["say", "rtc 讀錯位址，CPU 停在那一行。"], ["set", "rtc", "停住了", "bad"], ["shake", "rtc"], ["send", "rtc", "core", "第幾行、哪個位址", "bad"],
      ["set", "core", "知道錯在哪", "good"], ["set", "shell", "沒收到錯的", "good"], ["say", "錯的東西沒有傳出去，核心還知道錯在哪一行。"],
    ],
  },
  mmu: {
    name: "記憶體規則", formal: "MMU 和頁表",
    is: "核心替每個程式寫一張表：哪些位址可以用、能不能寫。CPU 裡的 MMU 在每次讀寫時都對照這張表。",
    when: "每一次讀寫都在用，只是平常沒感覺。寫錯位址的時候才看得出來：錯的是一個程式，不是整台。",
    actors: { rtc: [0, 0, "rtc"], rule: [1, 0, "CPU"], shell: [2, 0, "shell"] },
    without: [
      ["say", "rtc 有個錯，寫到別人的記憶體。"], ["send", "rtc", "rule", "寫入亂碼"], ["send", "rule", "shell", "寫入亂碼", "bad"],
      ["set", "shell", "資料壞了", "bad"], ["shake", "shell"], ["say", "壞的是 rtc，當掉的卻是 shell，很難查。"],
    ],
    with: [
      ["say", "CPU 對照規則：這塊不是 rtc 的。"], ["no", "rtc", "rule", "寫入亂碼"], ["set", "rtc", "停住了", "bad"],
      ["set", "shell", "沒事", "good"], ["say", "誰寫錯，就停誰。"],
    ],
  },
  el: {
    name: "權限等級", formal: "EL0、EL1",
    is: "CPU 記著現在執行的是誰：一般程式在 EL0，核心在 EL1。同一個位址，核心可以讀，一般程式不行。",
    when: "一般程式想碰只有核心能碰的東西時，例如改記憶體規則、關中斷。電腦和手機都有這兩級，Intel 的叫 ring 3 和 ring 0。",
    actors: { shell: [0, 0, "shell"], cpu: [1, 0, "CPU"], core: [2, 0, "核心的記憶體"] },
    without: [
      ["say", "大家權限一樣，誰都可以讀寫核心的記憶體。"], ["send", "shell", "cpu", "讀"], ["send", "cpu", "core", "讀"], ["send", "core", "shell", "所有程式的資料"],
      ["say", "還可以改記憶體規則，放自己到處走。"], ["send", "shell", "core", "改規則", "bad"], ["set", "core", "被改掉了", "bad"],
    ],
    with: [
      ["say", "現在執行的是 shell，在 EL0。"], ["set", "shell", "EL0", "ask"], ["no", "shell", "cpu", "讀核心的記憶體"],
      ["set", "shell", "停住了", "bad"], ["set", "core", "沒被碰到", "good"], ["say", "要核心幫忙，只能從核心開的門（系統呼叫）進去。"],
    ],
  },
  irq: {
    name: "中斷", formal: "IRQ",
    is: "裝置有事的時候主動通知 CPU。CPU 先放下手上的事，處理完再回來。",
    when: "等一件不知道什麼時候發生的事：按鍵、網路封包到了、鬧鐘響了。",
    actors: { rtc: [0, 0, "rtc"], cpu: [1, 0, "CPU"], shell: [2, 0, "shell"], clock: [0, 1, "時鐘晶片"] },
    without: [
      ["say", "rtc 只能一直去問：到了沒？"], ["set", "cpu", "都在跑 rtc", "bad"], ["send", "rtc", "clock", "到了沒？"], ["send", "rtc", "clock", "到了沒？"], ["set", "shell", "輪不到我", "bad"], ["send", "rtc", "clock", "到了沒？"],
      ["say", "CPU 的時間都花在問，別人用不到。"],
    ],
    with: [
      ["send", "rtc", "clock", "到了叫我"], ["set", "rtc", "睡著", "off"], ["set", "cpu", "在跑 shell", "good"], ["set", "shell", "可以打字", "good"],
      ["say", "等的時候 CPU 給別人用。"], ["wait", 800], ["send", "clock", "cpu", "叮"], ["send", "cpu", "rtc", "起來"], ["set", "rtc", "醒了", "ask"], ["say", "響了才叫醒 rtc。"],
    ],
  },
  mask: {
    name: "關掉中斷", formal: "mask",
    is: "叫中斷控制器先不要轉送某個裝置的鈴聲。鈴還可以響，只是不會吵到 CPU。",
    when: "會處理這個鈴的程式死了或還沒準備好的時候。順序很重要：先關、再清理、新的準備好才打開。",
    actors: { clock: [0, 0, "時鐘晶片"], core: [1, 0, "核心"], shell: [2, 0, "shell"], rtc: [1, 1, "rtc"] },
    without: [
      ["set", "rtc", "死了", "bad"], ["say", "rtc 死了，沒有人能把鬧鐘按掉。"], ["send", "clock", "core", "叮"], ["send", "clock", "core", "叮叮"], ["set", "core", "一直被叫", "bad"], ["send", "clock", "core", "叮叮叮"],
      ["set", "shell", "輪不到我", "bad"], ["say", "核心一直在接同一聲鈴，別的程式動不了。"],
    ],
    with: [
      ["set", "rtc", "死了", "bad"], ["set", "core", "時鐘的先關", "good"], ["say", "核心在 rtc 死掉的當下，先關時鐘的中斷。"], ["no", "clock", "core", "叮"],
      ["set", "shell", "可以打字", "good"], ["say", "新的 rtc 準備好以後才打開。"], ["set", "rtc", "新的，準備好了", "good"], ["send", "clock", "core", "叮"], ["send", "core", "rtc", "起來"],
    ],
  },
  root: {
    name: "root", formal: "supervisor，負責重開別人的程式",
    is: "一個很小的程式，只做一件事：有人死了就請核心重開。它自己也在 EL0，權力只有「重開」和「聽死訊」。",
    when: "服務不能沒有人顧的時候。Linux 的 systemd、手機系統裡看著各個服務的程式，做的是同一件事。",
    actors: { shell: [0, 0, "shell"], core: [1, 0, "核心"], rtc: [2, 0, "rtc"], root: [1, 1, "root"] },
    without: [
      ["set", "root", "沒有這個人", "off"], ["set", "rtc", "死了", "bad"], ["send", "shell", "core", "幾點？"], ["send", "core", "shell", "對方不在", "bad"], ["send", "shell", "core", "幾點？"], ["send", "core", "shell", "對方不在", "bad"],
      ["set", "shell", "永遠問不到", "bad"], ["say", "核心知道 rtc 死了，但沒有人管。只能整台重開。"],
    ],
    with: [
      ["set", "rtc", "死了", "bad"], ["send", "core", "root", "rtc 死了", "bad"], ["send", "root", "core", "重開它"], ["send", "core", "rtc", "放一份新的"], ["set", "rtc", "新的", "good"],
      ["send", "shell", "core", "幾點？"], ["send", "core", "rtc", "幾點？"], ["send", "rtc", "core", "11 點", "good"], ["send", "core", "shell", "11 點", "good"], ["say", "錄到的那一次，1.4 毫秒就換好了。"],
    ],
  },
  epoch: {
    name: "輪次", formal: "epoch",
    is: "時鐘服務每死一次，輪次就加一。紙條除了號碼，還要是同一輪的才算數。",
    when: "換了一個新的服務，舊的那個卻還有東西留在路上時。micro-os 的號碼本來就不重複，輪次是第二道鎖。",
    actors: { shell: [0, 0, "shell"], core: [1, 0, "核心"], rtc: [2, 0, "新的 rtc"], old: [2, 1, "舊的 rtc"] },
    without: [
      ["set", "old", "死了", "bad"], ["say", "假設重開以後號碼從 1 編起。"], ["send", "shell", "core", "1 號：幾點？"], ["send", "core", "rtc", "1 號：幾點？"],
      ["say", "舊的留下的答案剛好也是 1 號。"], ["send", "old", "core", "1 號：昨天的答案", "bad"], ["send", "core", "shell", "1 號：昨天的答案", "bad"], ["set", "shell", "拿到舊的", "bad"],
    ],
    with: [
      ["set", "old", "死了", "bad"], ["set", "core", "現在第 2 輪", "ask"], ["send", "shell", "core", "第 2 輪 1 號：幾點？"], ["send", "core", "rtc", "第 2 輪 1 號"],
      ["say", "號碼一樣，輪次不同，退回。"], ["no", "old", "core", "第 1 輪 1 號：答案"], ["send", "rtc", "core", "第 2 輪 1 號：11 點", "good"], ["send", "core", "shell", "第 2 輪 1 號：11 點", "good"], ["set", "shell", "11 點", "good"],
    ],
  },
  limit: {
    name: "重開上限", formal: "restart limit",
    is: "同一個服務最多重開幾次。到了就停手，讓它留在死掉的狀態。micro-os 設 128 次。",
    when: "服務一開就死，重開也沒用的時候，例如設定檔寫錯。systemd 會在紀錄裡寫 Start request repeated too quickly。",
    actors: { shell: [0, 0, "shell"], root: [1, 0, "root"], rtc: [2, 0, "rtc"] },
    without: [
      ["set", "rtc", "死了", "bad"], ["send", "root", "rtc", "重開"], ["set", "rtc", "死了", "bad"], ["shake", "rtc"], ["send", "root", "rtc", "重開"], ["shake", "rtc"], ["set", "root", "第 5000 次", "bad"], ["send", "root", "rtc", "重開"], ["shake", "rtc"],
      ["set", "shell", "越來越慢", "bad"], ["say", "一直重開一個開不起來的東西，也沒有人發現它壞了。"],
    ],
    with: [
      ["set", "rtc", "死了", "bad"], ["set", "root", "第 127 次"], ["send", "root", "rtc", "重開"], ["shake", "rtc"], ["set", "root", "第 128 次"], ["send", "root", "rtc", "重開"], ["shake", "rtc"],
      ["set", "root", "不再重開", "ask"], ["set", "shell", "可以打字", "good"], ["say", "停手。時鐘壞了，其他照常，人看得到它壞了。"],
    ],
  },
};

// 其他的詞：[名稱, 是什麼, 什麼時候會碰到, 例子]
export const OTHERS = [
  ["執行的環境", [
    ["QEMU", "用軟體做出來的一台電腦。micro-os 以為自己在一台 ARM 機器上，其實是 QEMU 演給它看的。", "沒有那種硬體，或怕弄壞硬體的時候。", "這一頁的四個案例，全部是在 QEMU 裡跑出來的。"],
    ["TCG", "QEMU 把 ARM 的指令翻譯成你電腦看得懂的指令，再去執行。", "你的電腦是 Intel 或 AMD，卻要跑 ARM 的程式時。", "所以這裡的毫秒數比真的晶片慢，只能比先後，不能當成效能。"],
    ["Host、Guest", "Host 是你手上這台電腦，Guest 是 QEMU 裡面那台。", "看到錯誤訊息，要分清楚是哪一台說的。", "make 在 Host 上跑，micro-os 在 Guest 裡跑。"],
    ["WSL2", "在 Windows 裡面跑一個真的 Linux。", "用 Windows 的人要編譯這個專案時。", "在 WSL2 裡打 make play，一樣可以玩。"],
    ["AArch64", "ARM 的 64 位元指令，手機和 Apple 的 Mac 用的就是這一種。", "選編譯器的時候。", "用 Intel 電腦編譯 micro-os，要裝 aarch64 的編譯器。"],
    ["ELF", "Linux 上執行檔的格式，寫著哪一段是程式、哪一段是資料、從哪裡開始執行。", "核心要把一個程式放進記憶體的時候。", "shell、rtc、root 各是一個 ELF，建置時先打包進核心。"],
    ["Image", "把核心攤平成一整塊，開機時直接放進記憶體就能跑。", "開機的那一刻，還沒有人會讀 ELF 的時候。", "build/kernel.img 就是交給 QEMU 的那一塊。"],
    ["ABI", "兩段編譯好的程式要怎麼交接：哪個暫存器放什麼。", "一般程式呼叫核心的時候。", "x8 放要做哪件事的編號，x0 到 x5 放參數，兩邊都照這個約定。"],
    ["裝置樹（FDT、DTB）", "一張清單，寫著這台機器有哪些硬體、各在哪個位址。", "同一個核心要在不同機器上開機時。", "核心一開機先讀這張清單，才知道時鐘晶片在哪裡。"],
  ]],
  ["記憶體", [
    ["虛擬位址、實體位址（VA、PA）", "程式用的是虛擬位址，記憶體晶片上的是實體位址，中間由 CPU 換算。", "兩個程式用同一個位址，卻不會打架的時候。", "shell 和 rtc 的程式都放在同一個虛擬位址，實際上在不同的地方。"],
    ["頁表、PTE", "換算用的那張表。表裡的一格叫 PTE，記著一小塊記憶體在哪裡、能不能寫。", "核心決定誰能用哪塊記憶體時，改的就是它。", "「偷看核心」被擋下來，是因為那一格寫著只有核心能用。"],
    ["TLB", "CPU 把最近換算過的結果記在手邊，不用每次查表。", "改了頁表，卻還照舊的結果走的時候。", "切換到另一個程式時，核心要先把舊的結果清掉。"],
    ["W^X、XN", "一塊記憶體可以寫，就不能拿來執行；XN 是「不准執行」的記號。", "有人想把一段程式塞進資料裡，再騙系統執行它的時候。", "micro-os 的堆疊和資料都標了 XN。"],
    ["MMIO", "把硬體的開關放在某些記憶體位址上，讀寫那個位址就是在操作硬體。", "驅動程式和裝置說話的時候。", "rtc 往時鐘晶片的位址寫一個數字，就設好了鬧鐘。別的程式的表裡沒有這個位址。"],
  ]],
  ["進出核心", [
    ["例外（exception）", "CPU 從一般程式跳進核心的統稱。fault、中斷、系統呼叫都算。", "只要核心要接手，就是發生了一次例外。", "你按一個鍵，也是一次例外。"],
    ["SVC、系統呼叫（syscall）", "一般程式請核心幫忙的正式入口。SVC 是按門鈴的那個指令。", "程式要傳紙條、睡覺、在畫面上印字的時候。", "shell 傳紙條，就是執行一次 SVC。"],
    ["向量表（vector）", "一張固定的門牌：發生哪一種例外，就跳到哪一段程式。", "例外發生的那一瞬間，CPU 照著它跳。", "開機時核心先把這張表的位置告訴 CPU，不然第一個錯誤就沒人接。"],
    ["trap frame", "進核心之前，把這個程式的暫存器全部抄下來。", "處理完要回去，從剛才那一行接著做的時候。", "中斷打斷了 shell，shell 自己完全不知道。"],
    ["ESR、FAR、ELR、SPSR", "出事時 CPU 留下的四張便條：為什麼、哪個位址、哪一行、當時的狀態。", "要查是哪裡出錯的時候。", "make demo 印的 [FAULT] 那一行，就是把它們印出來。"],
    ["排程、時間片", "CPU 只有一個，核心決定輪到誰。每次最多給一小段時間，這段叫時間片。", "有程式一直佔著 CPU 不放的時候。", "micro-os 每 5 毫秒看一次，root 有事就先讓 root 做。"],
  ]],
  ["紙條和等待", [
    ["RPC", "送出一個要求，等對方回覆，用起來像在呼叫一個函式。", "一個程式要別人做事，又需要結果的時候。", "shell 問 rtc 現在幾點，是一次 RPC。"],
    ["handle", "核心發給程式的號碼牌，代表它可以用的某個東西。", "程式要指名「我要用那個」的時候。", "shell 用 1 號牌傳紙條、2 號牌等鍵盤，號碼只在它自己手上有意義。"],
    ["權利（rights）", "號碼牌上寫著可以做哪幾件事。", "同一個東西，不同的人能做的事不一樣時。", "root 可以重開別人，shell 只能留話給 root。shell 去叫重開，核心會拒絕。"],
    ["instance", "這是第幾個。服務重開一次就加一。", "要分清楚說話的是舊的還是新的。", "看圖上 rtc 寫的「第 2 個」。"],
    ["deadline", "把「最多等 1 秒」換算成「幾點幾分截止」。", "等到一半被打斷，還要知道剩多久的時候。", "核心記的是截止的時刻，中間被中斷幾次都不會多等。"],
    ["pending", "事情發生了，還沒有人處理，先記一筆。", "鈴響的時候，該處理的人剛好還沒開始等。", "rtc 先設鬧鐘、晚一步才睡，中間響了也不會漏掉。"],
    ["notification", "只說「有事」，不帶內容的通知。響三次和響一次，看起來一樣。", "只需要知道該去看一下的時候。", "鍵盤中斷只叫醒 shell，按了哪些鍵，由 shell 自己去讀。"],
    ["note", "shell 留給 root 的一句話，root 替它保管。", "程式死了，記憶全部清掉，又有東西不能忘的時候。", "偷看核心以後 shell 換了一個，任務做到第幾個還接得上。"],
  ]],
  ["硬體", [
    ["RTC", "關機也會繼續走的時鐘。這個專案裡，管它的程式也叫 rtc。", "電腦開機就知道現在幾點，靠的是它。", "打 time，rtc 會去讀它，再把時間告訴你。"],
    ["PL031", "ARM 設計的一款時鐘晶片，QEMU 演的就是這一款。", "寫驅動程式，要查每個位址是做什麼的時候。", "rtc 照 PL031 的說明書設鬧鐘。"],
    ["UART", "一次送一個字的通訊線，最簡單的螢幕和鍵盤。", "剛開機，什麼顯示功能都還沒有的時候。", "你在 micro-os 裡打的每個字、看到的每個字，都走這條線。"],
    ["GIC", "中斷的總機。所有裝置的鈴都先到它這裡，它再轉給 CPU。", "核心要開關某一個裝置的中斷時。", "「關掉時鐘的中斷」，就是叫 GIC 不要轉那一支。"],
    ["PPI、SPI", "PPI 是某個 CPU 專用的中斷，SPI 是大家共用的。", "看裝置樹，要換算中斷編號的時候。", "計時器是 PPI，時鐘晶片和鍵盤是 SPI。"],
    ["計時器（timer）", "CPU 自己帶的倒數器，到了就發中斷。", "核心要在 1 秒後叫醒某個程式的時候。", "「只肯等 1 秒」是靠它數的，不是靠時鐘晶片。"],
    ["EOI", "跟 GIC 說「這一聲我接到了」。", "每處理完一次中斷。", "沒說的話，GIC 會以為你還在忙，同一種鈴不再送來。"],
    ["ACK", "裝置的事處理完了，請核心把這個中斷重新打開。", "rtc 按掉鬧鐘以後。", "鬧鐘還在響就來 ACK，核心會拒絕，不然馬上又響一次。"],
  ]],
];
