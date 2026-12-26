#include "common.h"
#include "text.h"
#include <stdbool.h>

/* 互動模式的命令列。它是一般的 EL0 程式：擁有鍵盤中斷，UART 只能讀；
 * 自己也會死，死了由 root 重開。要跨過重啟的只有留給 root 的 note。 */

#define LESSONS 4u
#define LINE_MAX 40u
#define KERNEL_ADDRESS UINT64_C(0x40080000)
#define UNMAPPED_ADDRESS UINT64_C(0x1000)

static uint64_t note;
static bool rtc_gone;

static uint64_t lesson(void) { return note & NOTE_LESSON; }
static void leave_note(uint64_t value)
{
    note = value;
    CHECK(user_call(SYS_NOTE, boot->control, note, 0, 0, 0, 0).status == E_OK);
}
static void say_number(const char *before, uint64_t value, const char *after)
{
    struct text t;
    text_begin(&t);
    put(&t, before); put_number(&t, value); put(&t, after);
    text_send(&t);
}

/* ---- 課程 ---- */

static void show_lesson(void)
{
    static const char *const title[LESSONS] = {
        "break the clock.  Type: \033[1mcrash rtc",
        "read memory that is not yours.  Type: \033[1mpeek kernel",
        "stop waiting.  Type: \033[1malarm 3 1",
        "break it until root gives up.  Type: \033[1mcrash rtc forever",
    };
    uint64_t now = lesson();
    if (now < 1 || now > LESSONS) return;
    struct text t;
    text_begin(&t);
    put(&t, "\n\033[36mLesson "); put_number(&t, now); put(&t, " of 4: ");
    put(&t, title[now - 1]); put(&t, "\033[0m\n");
    text_send(&t);
}
static void finish_lesson(uint64_t done)
{
    if (lesson() != done) return;
    leave_note((note & ~(uint64_t)NOTE_LESSON) | (done + 1));
    if (done == LESSONS)
        log_text("\n\033[36mAll 4 lessons done.\033[0m Try your own ideas, or type quit.\n");
    else show_lesson();
}

/* ---- 和 rtc 說話 ---- */

/* rtc 回答時：word[1] 時間、word[2] 第幾代、word[3] 被退回的遲到回覆數。 */
static struct syscall_result ask_rtc(uint64_t patience_ms)
{
    struct syscall_result answer;
    uint64_t until = user_syscall(SYS_CLOCK).word[0] + patience_ms;
    for (;;) {
        answer = rpc(1000, RTC_GET_TIME, 0, 0, 0);
        if (answer.status == E_OK || user_syscall(SYS_CLOCK).word[0] >= until) return answer;
        sleep_ms(5);
    }
}
/* 放慢時重開要將近三秒；真實速度下半秒沒回來，就是 root 不再重開它。 */
static struct syscall_result wait_for_rtc(void)
{
    struct syscall_result answer = ask_rtc(note & NOTE_REAL ? 500 : 6000);
    if (answer.status != E_OK) rtc_gone = true;
    return answer;
}
static bool need_rtc(void)
{
    if (!rtc_gone && wait_for_rtc().status == E_OK) return true;
    log_text("rtc is gone for good: it has no restarts left.\nThe rest still runs. To start over: quit, then make play.\n");
    return false;
}

/* ---- 命令 ---- */

static void crash_rtc(void)
{
    if (!need_rtc()) return;
    CHECK(rpc(1000, RTC_CRASH, 0, 0, 0).status == E_PEER_DIED);
    log_text("rtc died while holding your request. You were told at once.\n");
    struct syscall_result answer = wait_for_rtc();
    if (answer.status != E_OK) { (void)need_rtc(); return; }
    say_number("rtc is back (gen ", answer.word[2], "). Did the system stop? No.\n");
    if (lesson() == 1)
        log_text("rtc is an ordinary program. The kernel stopped its bad read,\nand root started a fresh copy.\n");
    finish_lesson(1);
}
static void crash_forever(void)
{
    if (!need_rtc()) return;
    uint64_t before = note, crashes = 0;
    leave_note(note | NOTE_REAL);
    log_text("Breaking rtc again and again, at real speed. Watch the counter.\n");
    while (!rtc_gone) {
        CHECK(rpc(1000, RTC_CRASH, 0, 0, 0).status == E_PEER_DIED);
        crashes++;
        (void)wait_for_rtc();
        sleep_ms(25);
    }
    leave_note(before);
    say_number("After ", crashes, " more crashes rtc did not come back.\n");
    say_number("root may restart it ", RESTART_LIMIT, " times, then it stops trying.\nThe system still runs: you can still type.\n");
    finish_lesson(4);
}
static _Noreturn void die_reading(uint64_t address)
{
    (void)*(volatile uint64_t *)address;
    report(0, __LINE__); /* 讀得到才會走到這裡 */
}
static void alarm(uint64_t seconds, uint64_t patience)
{
    if (seconds < 1 || seconds > 3 || patience < 1 || patience > 9) {
        log_text("alarm takes 1 to 3 seconds, and you can wait 1 to 9.\n");
        return;
    }
    if (!need_rtc()) return;
    uint64_t refused = ask_rtc(1000).word[3];
    struct text t;
    text_begin(&t);
    put(&t, "rtc will answer in "); put_number(&t, seconds);
    put(&t, " s. You wait "); put_number(&t, patience); put(&t, " s at most.\n");
    text_send(&t);
    struct syscall_result answer = rpc(patience * 1000, RTC_WAIT_ALARM, seconds, 0, 0);
    if (answer.status == E_OK && answer.word[0] == E_OK) {
        log_text("Ring! rtc answered in time.\n");
        return;
    }
    if (answer.status != E_TIMEOUT) { log_text("rtc could not set the alarm.\n"); return; }
    log_text("Time is up. You stopped waiting; rtc does not know yet.\n");
    answer = ask_rtc(6000);
    if (answer.status != E_OK || answer.word[3] <= refused) {
        log_text("rtc has not answered yet.\n");
        return;
    }
    log_text("rtc answered too late, and the kernel refused the answer.\nOne request ends once: an answer or a timeout, never both.\n");
    finish_lesson(3);
}
static void show_time(void)
{
    if (!need_rtc()) return;
    uint64_t second = ask_rtc(1000).word[1] % 86400;
    struct text t;
    text_begin(&t);
    put_digits(&t, second / 3600, 2); put(&t, ":"); put_digits(&t, second / 60 % 60, 2);
    put(&t, ":"); put_digits(&t, second % 60, 2); put(&t, " UTC, says rtc\n");
    text_send(&t);
}
static void set_speed(bool real)
{
    leave_note(real ? note | NOTE_REAL : note & ~(uint64_t)NOTE_REAL);
    log_text(real ? "Restarts now run at real speed. The board shows the time.\n"
                  : "Restarts are slowed down again, so you can see each step.\n");
}
static _Noreturn void quit(void)
{
    log_text("\033[r\033[999;1H\nStopped because you asked, not because something crashed.\n");
    report(1, CASE_PLAY);
}
static bool same(const char *a, const char *b)
{
    while (*a && *a == *b) { a++; b++; }
    return *a == *b;
}
static void run(const char *line)
{
    if (!*line) return;
    if (same(line, "help"))
        log_text("crash rtc           break the clock service\n"
                 "crash rtc forever   until root gives up\n"
                 "crash shell         break this shell\n"
                 "peek kernel         read the kernel's memory\n");
    if (same(line, "help"))
        log_text("alarm 3 1           ring in 3 s, but wait only 1 s\n"
                 "time                ask rtc for the time\n"
                 "speed real          do not slow restarts down (or: speed slow)\n"
                 "quit\n");
    else if (same(line, "crash rtc")) crash_rtc();
    else if (same(line, "crash rtc forever")) crash_forever();
    else if (same(line, "crash shell")) {
        log_text("This shell dies now. Watch the board.\n");
        die_reading(UNMAPPED_ADDRESS);
    } else if (same(line, "peek kernel")) {
        log_text("Reading 0x40080000, where the kernel lives...\n");
        leave_note(note | NOTE_PEEK);
        die_reading(KERNEL_ADDRESS);
    } else if (same(line, "time")) show_time();
    else if (same(line, "speed real")) set_speed(true);
    else if (same(line, "speed slow")) set_speed(false);
    else if (same(line, "quit")) quit();
    else {
        const char *word = "alarm ";
        while (*word && *line == *word) { line++; word++; }
        bool one = !*word && *line >= '0' && *line <= '9' && !line[1];
        bool two = !*word && *line >= '0' && *line <= '9' && line[1] == ' ' && line[2] >= '0' && line[2] <= '9' && !line[3];
        if (one) alarm((uint64_t)(*line - '0'), 9);
        else if (two) alarm((uint64_t)(*line - '0'), (uint64_t)(line[2] - '0'));
        else log_text("I do not know that one. Type help.\n");
    }
}

/* ---- 鍵盤 ---- */

static bool key_waiting(void) { return !(*(volatile uint32_t *)(boot->uart_va + 0x18) & (1u << 4)); }
static char read_key(void)
{
    /* 先讀完再 ACK：ACK 之前又有字進來，核心會回 E_BUSY，不會漏掉。 */
    while (!key_waiting()) {
        int64_t status = user_call(SYS_IRQ_ACK, boot->irq, 0, 0, 0, 0, 0).status;
        CHECK(status == E_OK || status == E_BUSY);
        if (status == E_BUSY || key_waiting()) continue;
        status = user_call(SYS_WAIT, boot->irq, 1000, 0, 0, 0, 0).status;
        CHECK(status == E_OK || status == E_TIMEOUT);
    }
    return (char)*(volatile uint32_t *)boot->uart_va;
}
/* 去頭尾空白、連續空白算一個、大寫當小寫。 */
static void read_line(char *line)
{
    unsigned used = 0;
    unsigned escape = 0; /* 1：剛收到 ESC；2：在方向鍵之類的序列中間 */
    log_text("> ");
    for (;;) {
        char key = read_key();
        if (escape == 1) { escape = key == '[' || key == 'O' ? 2 : 0; if (escape) continue; }
        else if (escape == 2) { if (key >= '@' && key <= '~') escape = 0; continue; }
        if (key == '\033') { escape = 1; continue; }
        if (key == '\r' || key == '\n') break;
        if ((key == 0x7f || key == '\b') && used) { used--; log_text("\b \b"); continue; }
        if (key < ' ' || key > '~' || used == LINE_MAX) continue;
        line[used++] = key;
        char echo[2] = { key, 0 };
        log_text(echo);
    }
    log_text("\n");
    unsigned kept = 0;
    for (unsigned n = 0; n < used; n++) {
        char c = line[n];
        if (c == ' ' && (!kept || line[kept - 1] == ' ')) continue;
        line[kept++] = c >= 'A' && c <= 'Z' ? (char)(c + 'a' - 'A') : c;
    }
    if (kept && line[kept - 1] == ' ') kept--;
    line[kept] = 0;
}

void user_main(void)
{
    CHECK(boot->version == UAPI_VERSION && boot->role == ROLE_SHELL && boot->test_case == CASE_PLAY);
    CHECK(user_call(SYS_RESTART, boot->control, ROLE_RTC, 0, 0, 0, 0).status == E_RIGHTS);
    CHECK(user_call(SYS_READY, boot->irq, 0, 0, 0, 0, 0).status == E_OK);
    note = boot->note;
    log_text("\033[?25h");
    if (boot->instance == 1) {
        log_text("Three programs run up there. Break them and see what happens.\nType a line and press Enter. help lists everything.\n");
        leave_note((boot->note & (NOTE_REAL | NOTE_WEB)) | 1);
        show_lesson();
    } else {
        say_number("You are back, in a new shell (gen ", boot->instance, ").\n");
        if (note & NOTE_PEEK) {
            log_text("The processor refused the read. No data came out,\nand only the shell died.\n");
            leave_note(note & ~(uint64_t)NOTE_PEEK);
        }
        log_text("The new shell remembers nothing. root kept your place for it.\n");
        if (lesson() == 2 && !(note & NOTE_PEEK) && (boot->note & NOTE_PEEK)) finish_lesson(2);
        else show_lesson();
    }
    for (;;) {
        char line[LINE_MAX + 1];
        read_line(line);
        run(line);
    }
}
