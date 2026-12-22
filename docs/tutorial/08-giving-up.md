# 一直修不好的服務：什麼時候停手

店裡的找零機卡住了，店員把它重開，好了。過一會兒又卡，再重開。如果每次重開都馬上又卡，繼續重開只是讓店員一直站在機器前面。到某個次數就該停手，貼上「故障」，讓客人不要再等。

[第 03 章](03-rtc-recovery.md)的時鐘服務當掉後，監督者 root 會把它重建。這一章看它一直當掉、重建到上限之後的事。

## 圖 1：最後一次當掉

圖裡有四個角色：client 是客人，RTC 是時鐘服務，root 是店員，核心負責記次數。

```mermaid
sequenceDiagram
    autonumber
    participant C as client
    participant R as RTC 服務
    participant K as 核心
    participant S as root
    C->>R: 請求（讓它當掉）
    R--xK: 讀了不屬於它的位址
    K->>C: 對方死了
    K->>S: 死亡事件
    S->>K: 請重建
    K->>S: 不行，已經重建 128 次
    S->>S: 停手，不再要求重建
    C->>K: 再呼叫一次
    K->>C: 對方死了（立刻回答）
```

①到⑤和平常的重啟一樣。不同的是⑥：核心數過次數，拒絕了。⑧和⑨是停手之後的日子，client 每次呼叫都立刻得到答案，不會等到逾時。

## 為什麼由核心記次數

root 決定要不要重建，核心只負責說「還可以」或「不行」。次數放在核心，是因為 root 自己也可能寫錯：假如 root 的次數記錯了，或是忘了記，核心這一關還在。

被拒絕之後怎麼辦，核心不管。這裡的 root 選擇停手並繼續執行。換一個系統，也可以選擇通知維修人員，或讓整台機器重新開機。

## 停手之後，還有三件事要對

- **等待的人要被叫醒。** 最後一次當掉時，client 正在等回覆。如果清理只在「之後會重建」時才做，這個 client 就會一直等下去。
- **之後來的人不能白等。** client 願意等一秒，但答案應該馬上回來。測試連續呼叫 100 次，全部加起來要在一秒內結束。
- **其他部分照常。** root 和 client 都還在執行，頁表用量也和開機時一樣。

## 重啟 100 次的測試為什麼不夠

專案原本就有連續當掉 100 次的測試（`p7-regression`）。上限是 128，所以它從來沒有走到拒絕的那一行。

2026-12-23 做了七個改壞的版本，每個只改一處，各跑一次兩個測試：

| 改壞的地方 | 重啟 100 次 | 用完上限（`p7-limit`） |
|---|---|---|
| 1. 拿掉上限，一直重建 | 通過 | 抓到 |
| 2. 少算一次，127 次就拒絕 | 通過 | 抓到 |
| 3. 拒絕時還是把服務編號加一 | 通過 | 抓到 |
| 4. 對死掉的服務回答「還沒準備好」 | 通過 | 抓到 |
| 5. 拒絕時回答「忙碌」 | 通過 | 抓到 |
| 6. 最後一次當掉時，沒有叫醒等待的 client | 通過 | 抓到 |
| 7. root 被拒絕後自己結束 | 通過 | 抓到 |

重複很多次，只說明同一條路走得穩。上限、用完、拒絕這些只在邊界發生的事，要另外寫一個真的走到那裡的測試。

## 這個設計還缺什麼

**client 分不出「等一下就好」和「不會好了」。** 兩種情況得到的都是「對方死了」（`E_PEER_DIED`）。`user/common.h` 的 `ping_ready()` 遇到這個回答會等一毫秒再試，最多 1,000 次；服務不會回來時，這些重試都是白做的。要改的話，可以加一個新的回答，或讓 client 去問 root。這個專案的介面已經固定，所以沒有改，只寫在這裡。

**次數是從開機算起的總數。** 每天只當掉一次的服務，第 129 天也會被放棄。常見的做法是只算一段時間內的次數：systemd 用 `StartLimitIntervalSec` 和 `StartLimitBurst` 設定「多久之內最多啟動幾次」（[systemd.unit](https://www.freedesktop.org/software/systemd/man/latest/systemd.unit.html)）；Erlang 的 supervisor 用 `intensity` 和 `period`，超過時連 supervisor 自己也結束，交給上一層處理（[Supervisor Behaviour](https://www.erlang.org/doc/system/sup_princ.html)）。

## 自己跑一次

```sh
make qemu TEST=p7-limit
```

在作者的電腦上不到一秒。輸出很長，看最後幾行：

| 印出的字 | 發生了什麼 |
|---|---|
| `[REBUILD] instance=129 …` | 第 128 次重建，第 129 代服務上場 |
| `[DEATH] role=1 instance=129 …` | 它也當掉了 |
| `[RESTART_LIMIT] count=128 …`（兩行） | root 要求重建兩次，核心兩次都拒絕 |
| `[USER] root=gave-up` | root 停手，但還在執行 |
| `[RESTART] count=128 peer_died=129 …` | 重建 128 次；129 次當掉時，等待的 client 都有被告知 |

程式在三個地方：`kernel/task.c` 的 `SYS_RESTART`、`user/root.c` 的 `give_up()`、`user/client.c` 的 `service_gone_test()`。判斷結果對不對的是 `tools/gates.py` 的 `restart_limit_assertions()`。

## 練習

把 `include/uapi.h` 的 `RTC_RESTART_LIMIT` 改成 5，再跑 `make qemu TEST=p7-limit` 和 `make test-p7`。先猜：兩個命令都會通過嗎？

<details>
<summary>答案</summary>

第一個通過，第二個失敗。核心、root 和 client 用的是同一個數字，所以改了之後它們彼此仍然一致，第一個命令只看它們有沒有正常結束。第二個命令另外記著「應該是 128 次」，所以看得出規則被改了。測試期望的數字如果也從程式裡拿，就檢查不出這種改動。

做完記得改回 128。

</details>
