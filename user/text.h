#ifndef MICRO_USER_TEXT_H
#define MICRO_USER_TEXT_H
#include "common.h"

/* shell 留給 root 的話：只有最新的一份有效。shell 重開後從 BootInfo 拿回來。 */
#define NOTE_LESSON 7u  /* 目前第幾課，1 起算；0 是剛開機 */
#define NOTE_PEEK 8u    /* 正要去讀核心的記憶體 */
#define NOTE_REAL 16u   /* 重啟不放慢 */

#define BOARD_WIDTH 62u
#define BOARD_RIGHT "62"

/* 一次 SYS_LOG 最多 256 bytes，而且不會被別人插隊。 */
struct text { uint64_t used; char data[250]; };
static inline void text_begin(struct text *t) { t->used = 0; }
static inline void put_char(struct text *t, char c)
{
    if (t->used < sizeof(t->data)) t->data[t->used++] = c;
}
static inline void put(struct text *t, const char *s)
{
    while (*s) put_char(t, *s++);
}
static inline void put_digits(struct text *t, uint64_t value, unsigned width)
{
    char digits[20];
    unsigned n = 0;
    do { digits[n++] = (char)('0' + value % 10); value /= 10; } while (value);
    for (unsigned pad = n; pad < width; pad++) put_char(t, '0');
    while (n) put_char(t, digits[--n]);
}
static inline void put_number(struct text *t, uint64_t value) { put_digits(t, value, 1); }
static inline void put_hex(struct text *t, uint64_t value)
{
    unsigned shift = 60;
    while (shift && !(value >> shift & 15)) shift -= 4;
    put(t, "0x");
    for (;; shift -= 4) {
        put_char(t, "0123456789abcdef"[value >> shift & 15]);
        if (!shift) break;
    }
}
static inline void text_send(struct text *t)
{
    CHECK(user_call(SYS_LOG, (uint64_t)t->data, t->used, 0, 0, 0, 0).status == E_OK);
}
#endif
