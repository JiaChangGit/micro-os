#ifndef MICRO_TEST_CASES_H
#define MICRO_TEST_CASES_H
enum test_case {
    CASE_P2_MMIO = 20, CASE_P2_TEXT, CASE_P2_STACK, CASE_P2_KERNEL, CASE_P2_XN, CASE_P2_FP,
    CASE_P3_SCHED = 30, CASE_P3_IDLE,
    CASE_P4_IPC = 40, CASE_P5_RTC = 50, CASE_P5_TIMEOUT, CASE_P5_EARLY, CASE_P5_CLIENT_TIMEOUT,
    CASE_P6_RESTART = 60, CASE_P6_PENDING, CASE_P6_EXIT, CASE_P6_EVENT,
    CASE_P7_REGRESSION = 70, CASE_P7_DEMO, CASE_P7_LIMIT,
    CASE_PLAY = 80
};
/* 兩種互動模式同一套程式；開機時由核心告訴 root 和 shell 是哪一種。 */
#define NOTE_REAL 16u   /* 重啟不放慢 */
#define NOTE_WEB 32u    /* 網頁畫狀態，root 不畫看板 */
enum test_rtc_request { RTC_SLOW = 100, RTC_BUSY, RTC_CRASH };
#endif
