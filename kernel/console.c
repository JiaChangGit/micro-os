#include "kernel.h"
#include "irq.h"
#include "trace.h"
#include <stdarg.h>

static uint64_t uart;
static bool mute;
void console_init(uint64_t address) { uart = address; }
void console_mute(bool muted) { mute = muted; }
/* 打開接收與接收中斷；字元由擁有鍵盤的 task 讀，核心不讀。 */
void console_listen(void)
{
    mmio_write(uart + 0x30, 0x301); /* UARTEN、TXE、RXE */
    mmio_write(uart + 0x38, 1u << 4); /* RXIM */
}
static void putc(char c)
{
    while (mmio_read(uart + 0x18) & (1u << 5)) { }
    mmio_write(uart, (unsigned char)c);
}
void console_write(const char *text, size_t length)
{
    while (length--) putc(*text++);
}
static void number(void (*out)(char), uint64_t value, unsigned base)
{
    char digits[32];
    unsigned n = 0;
    do { digits[n++] = "0123456789abcdef"[value % base]; value /= base; } while (value);
    while (n) out(digits[--n]);
}
static void print(void (*out)(char), const char *format, va_list args)
{
    while (*format) {
        if (*format++ != '%') { out(format[-1]); continue; }
        int wide = *format == 'l';
        if (wide) ++format;
        char code = *format++;
        if (code == 's') {
            const char *s = va_arg(args, const char *);
            while (*s) out(*s++);
        } else if (code == 'u' || code == 'x') {
            uint64_t value = wide ? va_arg(args, unsigned long) : va_arg(args, unsigned);
            number(out, value, code == 'x' ? 16 : 10);
        } else if (code == 'd') {
            int value = va_arg(args, int);
            if (value < 0) { out('-'); number(out, (uint64_t)-(int64_t)value, 10); }
            else number(out, (unsigned)value, 10);
        } else out(code);
    }
}
void kprintf(const char *format, ...)
{
    if (mute) return;
    va_list args;
    va_start(args, format);
    print(putc, format, args);
    va_end(args);
}

/* ---- 給網頁看的事件 ---- */

static uint64_t trace_frequency; /* 0：關著 */
static char line[160];
static size_t used;
static uint64_t semihost(uint64_t operation, const void *block)
{
    register uint64_t x0 __asm__("x0") = operation;
    register const void *x1 __asm__("x1") = block;
    __asm__ volatile("hlt #0xf000" : "+r"(x0), "+r"(x1) :: "memory");
    return x0;
}
static void keep(char c) { if (used < sizeof(line) - 2) line[used++] = c; }
void trace_open(uint64_t frequency) { trace_frequency = frequency; }
static void append(const char *format, ...)
{
    va_list args;
    va_start(args, format);
    print(keep, format, args);
    va_end(args);
}
void trace(const char *format, ...)
{
    if (!trace_frequency) return;
    used = 0;
    append("t=%lu ", timer_now() * 1000000 / trace_frequency);
    va_list args;
    va_start(args, format);
    print(keep, format, args);
    va_end(args);
    line[used++] = '\n';
    line[used] = 0;
    (void)semihost(4, line); /* SYS_WRITE0 */
}
_Noreturn void test_exit(unsigned status)
{
    uint64_t block[] = {0x20026, status};
    (void)semihost(0x20, block);
    for (;;) __asm__ volatile("wfi");
}
_Noreturn void panic(const char *message)
{
    mute = false;
    if (uart) kprintf("[PANIC] %s\n", message);
    test_exit(1);
}
