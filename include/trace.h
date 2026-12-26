#ifndef MICRO_TRACE_H
#define MICRO_TRACE_H
#include <stdint.h>

/* 一件事一行，走 semihosting 的另一條通道，不和畫面上的字混在一起。
 * 平常是關的；只有 case=play-web 打開，給網頁用真的事件畫動畫。格式見 docs/tooling.md。 */
void trace_open(uint64_t frequency);
void trace(const char *format, ...) __attribute__((format(printf, 1, 2)));
#endif
