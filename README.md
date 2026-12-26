# micro-os

A very small operating system kernel for the 64-bit ARM processor, run in the QEMU emulator.
Three programs run on top of it: a supervisor, a clock service and a client. When the clock service crashes, the kernel cleans up and the supervisor starts it again, while the rest keeps running.
This README explains the idea for newcomers in Traditional Chinese; the [key-points report](docs/key-points.md) is the short technical version.

---

這是一個自己寫的小型作業系統核心，用來學一件事：**一個服務當掉時，系統怎麼不跟著倒，還能把它重新開起來**。它在 QEMU（用軟體模擬一台電腦的工具）裡執行，不需要 ARM 的開發板。

![系統圖上，打 crash rtc 以後時鐘服務讀了壞位址被擋下、死掉，核心關中斷、告訴還在等的 shell，root 再把它重開](docs/web.gif)

**[在瀏覽器裡看四個案例](https://jiachanggit.github.io/micro-os/)**，不用安裝，手機也可以。每一步都是真的執行時由核心記下來的，動畫放慢了幾百倍，實際只花幾毫秒（在模擬器裡量的）。碰到不懂的詞可以點開，看沒有它會怎樣、有它又是怎樣。

想直接看設計決定和驗證範圍，讀[重點報告](docs/key-points.md)。

## 先想像一間三個人的店

店裡有店長、修錶師傅和客人。客人不能自己進工作間，要透過櫃台（核心）把單子遞給師傅。師傅突然昏倒時，櫃台先鎖上工作間，告訴客人「這張單不會有結果了」，再通知店長。店長換一位新師傅，繼續營業。

```mermaid
flowchart TB
    A["① client（客人）<br/>要求：一秒後叫我"] -->|② 遞單，然後等| K["核心（櫃台）<br/>檢查身分、傳話、管時間"]
    K -->|③ 交給服務| R["RTC 服務（師傅）<br/>只有它碰得到時鐘晶片"]
    R -->|④ 時間到，回覆| K
    R -.->|⑤ 當掉| K
    K -.->|⑥ 通知| S["root（店長）<br/>把服務重新開起來"]
```

1. client 是一般程式，想請時鐘服務「一秒後叫我」。
2. 它不能直接叫服務，要請核心轉交，自己睡著等。
3. 核心確認它有權利這樣做，才交給服務。
4. 時鐘晶片時間到了會發出中斷，服務處理完，經由核心回覆。
5. 服務若當掉，核心先擋住它的裝置，再叫醒還在等的 client，告訴它對方不在了。
6. root 收到通知，請核心把服務重新載入，之後新的要求照常處理。

一般的核心把驅動程式放在核心裡，驅動程式出錯可能拖垮整台機器。這種把服務搬到外面、核心只留最少工作的做法，叫做微核心（microkernel）。

## 自己跑一次

需要 WSL2 或 Linux 上的 Ubuntu。先看要裝哪些套件，這個命令只會列出來，不會動手安裝：

```bash
git clone https://github.com/JiaChangGit/micro-os.git
cd micro-os
python3 tools/bootstrap.py
```

照它列的指令裝好之後，就可以玩：

```bash
make play
```

瀏覽器會打開同一個網頁，這次接著真的 micro-os：下面可以打字，圖上演的就是你剛才打的那一次。有四件事可以試：弄壞時鐘服務、偷看不屬於你的記憶體、等不及先走、一直弄壞到系統不再重啟它。`help` 列出所有命令，玩完在終端機按 Ctrl-C。網頁只有你這台電腦連得到。

沒有瀏覽器，就用 `make play-terminal` 在終端機裡玩。

想看核心自己記下的紀錄，執行另一個展示，約一秒：

```bash
make demo
```

找這幾行（數字可能不同）：

| 印出的字 | 發生了什麼 |
|---|---|
| `[TASK] role=1 el=0 instance=1` | 第 1 代時鐘服務開始執行 |
| `[FAULT] role=1 instance=1 …` | 它讀了不屬於它的位址，被處理器擋下來（這是展示故意安排的） |
| `[DEATH] role=1 instance=1 … masked=1` | 核心宣告它死亡；`masked=1` 表示時鐘的中斷已經先關掉 |
| `[REBUILD] instance=2 …` | root 要求重建，第 2 代上場 |
| `[RESTART] count=3 peer_died=3 old_token=3 …` | 一共重啟 3 次；每次都有一個等待中的 client 被告知「對方死了」；新一代服務故意拿作廢的單子來回覆，3 次都被拒絕 |
| `[TEST] CASE=p7-demo PASS` | 重啟之後，最後一次「一秒後叫我」真的成功 |

## 這裡最難的三件事

**同一件事只能完成一次。** client 等到不想等了，剛好服務也在這時候回覆。兩邊都想叫醒 client，核心要保證只有先到的算數。做法是每張單子有一個不重複的號碼，完成過就作廢。

**當掉的瞬間，裝置可能還在叫。** 服務死了，時鐘晶片仍然可能發出中斷。先關中斷、再清理、最後才讓人重啟，順序錯了，舊的中斷會跑到新服務手上。

**不能拆自己正站著的地板。** 核心處理服務的錯誤時，用的是那個服務的堆疊。要先切到 root 的堆疊，才能把舊的清掉重用。

## 名詞

| 名詞 | 白話 |
|---|---|
| 核心（kernel） | 作業系統最裡面的部分，決定誰可以執行、誰碰得到哪塊記憶體 |
| EL0、EL1 | ARM 處理器的權限等級。一般程式在 EL0，核心在 EL1 |
| task | 核心管理的一個執行單位，這裡固定有三個 |
| IPC、RPC | 程式之間傳話；RPC 是「送出要求，等回覆」 |
| 中斷（IRQ） | 裝置主動通知處理器「有事發生」 |
| 例外（exception） | 程式做了不允許的事，或請核心幫忙時，處理器切進核心的動作 |
| RTC | 計算時間的時鐘晶片 |

其中十二個詞在[網頁](https://jiachanggit.github.io/micro-os/)上有動畫，演沒有它和有它的差別。更完整的列表在[術語與縮寫](docs/tutorial/terms.md)。

## 接著讀什麼

1. [循序教學](docs/tutorial/README.md)：從一次錯誤開始，追到開機、傳話、中斷和重啟，每一章都有可以跑的命令。
2. [缺陷紀錄](docs/bugs.md)：開發時真的碰到的錯，怎麼找到、怎麼修。
3. [重點報告](docs/key-points.md)：設計決定、驗證了什麼、沒有驗證什麼。

以下是要動手改程式時才需要的資料。

## 環境的細節

使用 WSL Ubuntu 26、AArch64 GCC／binutils、QEMU、GDB 與 dtc；不需要 KVM，也不需要安裝 Windows Python 套件。

```bash
python3 tools/bootstrap.py
python3 tools/bootstrap.py --install
make toolcheck-target
```

不帶 `--install` 時只列出需求；安裝在 WSL 內透過 apt 與互動 sudo 進行。Windows 入口可用 `wsl.exe -d Ubuntu-26.04 -- ...`，原始碼與建置目錄保留在 WSL 的 Linux 檔案系統。

## 建置與驗證

| 指令 | 用途 |
|---|---|
| `make all` | 建置四個 EL0 ELF、驗證並打包固定 segments、連結核心 Image、匯出平台 DTB |
| `make check` | 檢查來源、設定、文件連結與 Python 工具測試 |
| `make test-p0` 至 `make test-p8` | 重跑個別 Phase 的 host／guest validator |
| `make phase-status` | 顯示收據狀態；來源改動後舊結果會標為 STALE |
| `make phase-check PHASE=P8` | 驗證 P8 及全部前置收據與原始證據 |
| `make context PHASE=P5` | 取得該 Phase 的契約、前置條件與相關檔案 |

建置輸出為 `build/kernel.elf`、`build/kernel.img`、`build/platform.dtb` 與 `build/user/*.elf`。Gate 收據在 `build/reports/gates/`；QEMU 原始輸出與命令在 `build/reports/qemu/`。`resource_delta` 只計算頁表頁數差異，不代表全部記憶體用量。

單獨執行個案時，case 名稱與 guest bootargs 必須一致：

```bash
python3 tools/run_qemu.py --image build/kernel.img --case p5-client-timeout \
    --boot-args case=p5-client-timeout --timeout 15
```

Harness PASS 只驗程序退出、marker、panic 與清理條件；Phase validator 另驗 exception、IPC 計數、IRQ、instance／epoch 與重啟順序。Host sanitizer 測試不能替代 guest 硬體路徑。

完成狀態由目前來源對應的 Gate 收據判定（`make phase-status`）。`make test` 執行工具檢查、host 測試及 P0–P8 Gate。

## 原始碼與文件

| 路徑 | 內容 |
|---|---|
| `arch/aarch64/` | entry、vectors、頁表、GICv3 與 physical timer |
| `kernel/task.c`、`kernel/state.c` | task、權限、等待、RPC、notification 與重啟 |
| `user/`、`include/uapi.h` | root／RTC／client／shell 與共用 syscall ABI |
| `web/`、`tools/play.py` | 網頁、四個案例的紀錄，以及 `make play` 的本機伺服器 |
| [專案契約](docs/project-contract.md) | 範圍、角色、等待語意與不變量 |
| [實作契約](docs/implementation.md) | 位址配置、ABI、排程、IRQ 與復原規則 |
| [Phase 與驗收](docs/phases.md) | Gate 與目前測試涵蓋範圍 |
| [工具與證據](docs/tooling.md) | CLI、報告、收據與驗證界線 |
| [缺陷紀錄](docs/bugs.md) | 實際發現的問題、定位與回歸 |
| [除錯參考](docs/debugging.md) | register、trace 與狀態檢查方式 |
| [循序教學](docs/tutorial/README.md) | 從一次例外追蹤到啟動、IPC、IRQ 與重啟 |

專用 skill 來源在 [skills/microkernel-engineering](skills/microkernel-engineering/SKILL.md)；可用 `make install-skill SKILLS_DIR=/path/to/codex/skills` 同步，執行前將範例路徑替換成實際 skills 目錄。功能與 ABI 以現行契約及程式定義為準；本機保留的舊版 HTML 不納入儲存庫，也不影響建置。

## 授權

[MIT](LICENSE)。`web/vendor/` 裡的 [xterm.js](https://github.com/xtermjs/xterm.js) 是別人的作品，也是 MIT，授權全文放在它旁邊。
