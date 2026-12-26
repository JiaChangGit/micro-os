#include "common.h"
#include "text.h"
#include <stdbool.h>

/* 核心拒絕再重啟之後，root 不再嘗試；其他 task 繼續執行。 */
static void give_up(void)
{
    CHECK(user_call(SYS_RESTART, boot->control, ROLE_RTC, 0, 0, 0, 0).status == E_LIMIT);
    CHECK(user_call(SYS_WAIT_DEATH, boot->control, 100, 0, 0, 0, 0).status == E_TIMEOUT);
    log_text("[USER] root=gave-up\n");
    for (;;) sleep_ms(1000);
}

/* ---- 互動模式：上面的狀態看板 ---- */

enum step { STEP_NONE, STEP_DEAD, STEP_CLEAN, STEP_RESTART, STEP_GAVE_UP };
static enum step step[ROLE_COUNT];
static bool slowed[ROLE_COUNT]; /* 上一次重啟有放慢，花的時間不能當真 */
static uint64_t shell_note, shown_second;

/* 每一行自成一次 SYS_LOG：存游標、畫、還原，不會打斷 shell 正在顯示的字。 */
static void row_begin(struct text *t, unsigned row)
{
    text_begin(t);
    put(t, "\0337\033["); put_number(t, row); put(t, ";1H\033[2K");
}
static void row_end(struct text *t, unsigned row)
{
    put(t, "\033["); put_number(t, row); put(t, ";" BOARD_RIGHT "H|\0338");
    text_send(t);
}
static struct syscall_result status(uint64_t role)
{
    struct syscall_result result = user_call(SYS_STATUS, boot->control, role, 0, 0, 0, 0);
    CHECK(result.status == E_OK);
    return result;
}
static void draw_role(unsigned row, const char *name, uint64_t role)
{
    struct syscall_result now = status(role);
    uint64_t alive = now.word[0], restarts = now.word[2], fault = now.word[3], took = now.word[4];
    struct text t;
    row_begin(&t, row);
    put(&t, "| "); put(&t, name);
    put(&t, alive ? "\033[1;32mALIVE\033[0m   gen " : "\033[1;37;41mDEAD \033[0m   gen ");
    put_number(&t, now.word[1]);
    put(&t, "\033["); put_number(&t, row); put(&t, ";28H");
    if (step[role] == STEP_DEAD) { put(&t, "read "); put_hex(&t, fault); put(&t, ": not allowed"); }
    else if (step[role] == STEP_CLEAN) put(&t, "cleaned up, IRQ is off");
    else if (step[role] == STEP_RESTART) put(&t, "restarting...");
    else if (step[role] == STEP_GAVE_UP) put(&t, "out of restarts, gave up");
    else if (restarts && !slowed[role]) {
        put(&t, "back in "); put_number(&t, took / 1000); put(&t, ".");
        put_digits(&t, took % 1000 / 10, 2); put(&t, " ms");
    } else if (restarts) put(&t, "back, slowed down");
    row_end(&t, row);
}
static void draw_clock(void)
{
    uint64_t second = user_syscall(SYS_CLOCK).word[0] / 1000;
    struct text t;
    row_begin(&t, 5);
    put(&t, "| restarts  rtc "); put_number(&t, status(ROLE_RTC).word[2]);
    put(&t, "/"); put_number(&t, RESTART_LIMIT);
    put(&t, "  shell "); put_number(&t, status(ROLE_SHELL).word[2]);
    put(&t, "/"); put_number(&t, RESTART_LIMIT);
    put(&t, "\033[5;48Huptime "); put_digits(&t, second / 60, 2);
    put(&t, ":"); put_digits(&t, second % 60, 2);
    row_end(&t, 5);
    shown_second = second;
}
static void draw_edge(unsigned row, const char *label)
{
    struct text t;
    text_begin(&t);
    put(&t, "\0337\033["); put_number(&t, row); put(&t, ";1H\033[2K+");
    for (unsigned column = 2; column < BOARD_WIDTH; column++) put_char(&t, '-');
    put(&t, "+\033["); put_number(&t, row); put(&t, ";4H ");
    put(&t, label); put(&t, " \0338");
    text_send(&t);
}
static void draw_board(void)
{
    if (shell_note & NOTE_WEB) return;
    draw_edge(1, "micro-os");
    draw_edge(6, shell_note & NOTE_REAL ? "real speed, inside the emulator" : "restarts slowed down for you");
    draw_role(2, "root    ", ROLE_ROOT);
    draw_role(3, "rtc     ", ROLE_RTC);
    draw_role(4, "shell   ", ROLE_SHELL);
    draw_clock();
}
/* 放慢給人看；時鐘照走。 */
static void pause_board(uint64_t ms)
{
    for (uint64_t waited = 0; waited < ms; waited += 50) {
        sleep_ms(50);
        if (!(shell_note & NOTE_WEB) && user_syscall(SYS_CLOCK).word[0] / 1000 != shown_second) draw_clock();
    }
}
static void recover(uint64_t role)
{
    /* shell 死的時候，輸入列跟著消失；新的 shell 會再把游標打開。 */
    if (role == ROLE_SHELL) log_text("\033[?25l\n");
    for (enum step next = STEP_DEAD; next <= STEP_RESTART && !(shell_note & NOTE_REAL); next++) {
        step[role] = next;
        draw_board();
        pause_board(next == STEP_DEAD ? 1200 : 800);
    }
    slowed[role] = !(shell_note & NOTE_REAL);
    struct syscall_result result = user_call(SYS_RESTART, boot->control, role, shell_note, 0, 0, 0);
    CHECK(result.status == E_OK || result.status == E_LIMIT);
    step[role] = result.status == E_OK ? STEP_NONE : STEP_GAVE_UP;
    if (result.status == E_LIMIT && role == ROLE_SHELL)
        log_text("shell is out of restarts, so nobody reads the keyboard now. Press Ctrl-C.\n");
    sleep_ms(1); /* 讓新的服務就緒，看板才量得到它花多久 */
    draw_board();
}
static _Noreturn void supervise(void)
{
    shell_note = boot->note;
    log_text(shell_note & NOTE_WEB ? "\033[0m\033[2J\033[H" : "\033[0m\033[2J\033[8r\033[8;1H");
    draw_board();
    for (;;) {
        uint64_t wait = 1000 - user_syscall(SYS_CLOCK).word[0] % 1000;
        struct syscall_result event = user_call(SYS_WAIT_DEATH, boot->control, wait, 0, 0, 0, 0);
        if (event.status == E_TIMEOUT) { draw_board(); continue; }
        CHECK(event.status == E_OK);
        shell_note = event.word[3];
        if (event.word[0]) recover(event.word[2]);
        else draw_board();
    }
}

void user_main(void)
{
    CHECK(boot->version == UAPI_VERSION && boot->role == ROLE_ROOT);
    if (boot->test_case == CASE_PLAY) supervise();
    if (boot->test_case >= CASE_P2_MMIO && boot->test_case <= CASE_P2_FP) {
        user_syscall(SYS_YIELD);
        user_syscall(SYS_YIELD);
        report(1, (unsigned)boot->test_case);
    }
    if (boot->test_case == CASE_P3_SCHED || boot->test_case == CASE_P3_IDLE) {
        for (unsigned count = 0; count < 3; count++) sleep_ms(10);
        report(1, (unsigned)boot->test_case);
    }
    unsigned restarts = boot->test_case == CASE_P7_REGRESSION ? 100 :
                        boot->test_case == CASE_P7_LIMIT ? RESTART_LIMIT :
                        boot->test_case == CASE_P6_PENDING ? 1 : 3;
    unsigned count = 0;
    if (boot->test_case == CASE_P6_EVENT) {
        sleep_ms(200);
        CHECK(user_call(SYS_RESTART, boot->control, ROLE_RTC, 0, 0, 0, 0).status == E_BUSY);
        struct syscall_result event = user_call(SYS_WAIT_DEATH, boot->control, 5000, 0, 0, 0, 0);
        CHECK(event.status == E_OK && event.word[0] == 1 && event.word[1] == 2);
        struct syscall_result result = user_call(SYS_RESTART, boot->control, ROLE_RTC, 0, 0, 0, 0);
        CHECK(result.status == E_OK && result.word[0] == 2);
        count = 1;
    }
    for (;;) {
        struct syscall_result event = user_call(SYS_WAIT_DEATH, boot->control, 5000, 0, 0, 0, 0);
        if (event.status == E_TIMEOUT) continue;
        CHECK(event.status == E_OK);
        CHECK((boot->test_case >= CASE_P6_RESTART && boot->test_case <= CASE_P6_EVENT) || boot->test_case == CASE_P7_REGRESSION ||
              boot->test_case == CASE_P7_DEMO || boot->test_case == CASE_P7_LIMIT);
        CHECK(count < restarts || boot->test_case == CASE_P7_LIMIT);
        CHECK(event.word[0] == (uint64_t)count + 1);
        struct syscall_result result = user_call(SYS_RESTART, boot->control, ROLE_RTC, 0, 0, 0, 0);
        if (count == restarts) {
            CHECK(result.status == E_LIMIT);
            give_up();
        }
        CHECK(result.status == E_OK && result.word[0] == (uint64_t)count + 2);
        count++;
    }
}
