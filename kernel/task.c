#include "kernel.h"
#include "task.h"
#include "uapi.h"
#include "vm.h"
#include "irq.h"
#include "trace.h"
#include "test_cases.h"
#include "user_images.h"

#define KSTACK_SIZE 8192u
#define ROLE_BYTES UINT64_C(0x20000)
#define FRAME_BASE UINT64_C(0x41000000)
#define TASKS 5u
#define IDLE 4u
#define IRQ_BIT 1u
#define MAX_MS 10000u

struct task {
    struct wait_state wait;
    struct trap *frame;
    uint64_t root, instance, pending;
    unsigned priority;
    bool entered;
};
static struct task task[TASKS];
static unsigned char stacks[TASKS][KSTACK_SIZE] __attribute__((aligned(4096)));
static unsigned current = IDLE, test_id, baseline_tables;
static const char *test_name;
static uint64_t frequency, epoch = 1, note;
static unsigned death_pending; /* 每個角色一個 bit */
static bool note_pending;
/* 可重啟的角色：RTC 擁有時鐘中斷，shell 擁有鍵盤中斷。 */
static struct service {
    uint64_t masked_status, raw_status, bound, died_at, recover_us, fault;
    uint32_t irq, bit;
    unsigned restarts;
    bool masked, ready;
} service[ROLE_COUNT];
static struct service *const rtc = &service[ROLE_RTC];
static struct exchange rpc;
static struct {
    unsigned svc, invalid, bad_pointer, continued, fault_ec;
    uint64_t fault_far;
    unsigned timer_irq, preemptions, sleep_wake, idle;
    unsigned calls, replies, busy, timeout, stale, denied, completed;
    unsigned keyboard, alarm, irq, device_timeout, early, ack, ack_rejected;
    unsigned peer_died, old_token, masked;
} stats;

extern void enter_frame(struct trap *) __attribute__((noreturn));

static bool isolation(void) { return test_id >= CASE_P2_MMIO && test_id <= CASE_P2_FP; }
static bool restartable(uint64_t id) { return id == ROLE_RTC || id == ROLE_SHELL; }
static uint64_t frame_base(unsigned id) { return FRAME_BASE + ROLE_BYTES * id; }
static void move(unsigned id, enum task_state state, uint64_t deadline)
{
    if (!state_move(&task[id].wait, state, deadline)) panic("invalid state transition");
}
static uint64_t deadline_ms(uint64_t ms)
{
    if (!ms || ms > MAX_MS) return 0;
    uint64_t now = timer_now(), delta = (frequency * ms + 999) / 1000;
    return now <= UINT64_MAX - delta ? now + delta : 0;
}
static void result(unsigned id, int64_t value)
{
    task[id].frame->x[0] = (uint64_t)value;
}
static void wake(unsigned id, int64_t value)
{
    result(id, value);
    move(id, T_READY, 0);
}

static void sync_code(uint64_t base, uint64_t size)
{
    uint64_t ctr;
    __asm__ volatile("mrs %0, ctr_el0" : "=r"(ctr));
    uint64_t line = UINT64_C(4) << ((ctr >> 16) & 15);
    for (uint64_t p = base & ~(line - 1); p < base + size; p += line)
        __asm__ volatile("dc cvau, %0" :: "r"(p) : "memory");
    __asm__ volatile("dsb ish; ic iallu; dsb ish; isb" ::: "memory");
}

static void load_role(unsigned id, bool first, uint64_t restart_note)
{
    struct task *t = &task[id];
    const struct user_image *image = &user_images[id];
    uint64_t base = frame_base(id), cursor = base + VM_PAGE_SIZE;
    if (first) {
        t->root = vm_new_root();
        if (!t->root) panic("task root exhausted");
    }
    memset((void *)(uintptr_t)base, 0, ROLE_BYTES);
    for (size_t n = 0; n < image->segment_count; ++n) {
        const struct user_segment *s = &image->segments[n];
        uint64_t size = (s->mem_size + VM_PAGE_SIZE - 1) & ~(uint64_t)(VM_PAGE_SIZE - 1);
        if (size > ROLE_BYTES || cursor > base + ROLE_BYTES - 0x4000 - size)
            panic("fixed image exceeds frame reservation");
        memcpy((void *)(uintptr_t)cursor, s->data, s->file_size);
        unsigned flags = (s->flags & USER_W ? VM_WRITE : 0) | (s->flags & USER_X ? VM_EXEC : 0);
        if (first) for (uint64_t p = 0; p < size; p += VM_PAGE_SIZE)
            if (vm_map_user(t->root, s->va + p, cursor + p, flags)) panic("user segment mapping");
        cursor += size;
    }
    if (first) {
        if (vm_map_user(t->root, USER_BOOTINFO_VA, base, 0)) panic("bootinfo mapping");
        for (unsigned p = 0; p < USER_STACK_PAGES; ++p)
            if (vm_map_user(t->root, USER_STACK_TOP - 0x4000 + p * VM_PAGE_SIZE,
                            base + ROLE_BYTES - 0x4000 + p * VM_PAGE_SIZE, VM_WRITE))
                panic("stack mapping");
        if (id == ROLE_RTC && vm_map_user(t->root, USER_RTC_VA, plat.rtc_base, VM_DEVICE | VM_WRITE))
            panic("RTC mapping");
        if (id == ROLE_SHELL && vm_map_user(t->root, USER_UART_VA, plat.uart_base, VM_DEVICE))
            panic("UART mapping");
        if (id == ROLE_SHELL && !(vm_query(t->root, USER_UART_VA) & (UINT64_C(1) << 7))) panic("UART writable by shell");
        if (vm_query(t->root, USER_STACK_TOP - 0x5000) & 1) panic("stack guard mapped");
    }
    struct boot_info *bi = (void *)(uintptr_t)base;
    *bi = (struct boot_info){UAPI_VERSION, id, t->instance, test_id,
        id == ROLE_RTC ? USER_RTC_VA : 0, 1, restartable(id) ? 2 : 0,
        id == ROLE_ROOT || id == ROLE_SHELL ? 3 : 0,
        id == ROLE_SHELL ? USER_UART_VA : 0, restart_note};
    memset(stacks[id], 0, KSTACK_SIZE);
    t->frame = (struct trap *)(void *)(stacks[id] + KSTACK_SIZE - sizeof(struct trap));
    t->frame->elr = image->entry;
    t->frame->sp = USER_STACK_TOP;
    t->frame->spsr = isolation() ? 0x3c0 : 0x340; /* EL0t；P2 仍遮蔽 IRQ。 */
    t->frame->x[0] = USER_BOOTINFO_VA;
    t->pending = 0;
    t->entered = false;
    move(id, T_READY, 0);
    sync_code(base, ROLE_BYTES);
}

static void invariant(void)
{
    unsigned running = 0;
    for (unsigned n = 0; n < TASKS; ++n) {
        struct task *t = &task[n];
        running += t->wait.state == T_RUNNING;
        if (t->wait.state > T_DEAD) panic("state range");
        bool timed = t->wait.state == T_SLEEP || t->wait.state == T_RECV || t->wait.state == T_REPLY ||
                     t->wait.state == T_NTFN || t->wait.state == T_DEATH;
        if (timed != (t->wait.deadline != 0)) panic("wait deadline invariant");
    }
    if (running > 1) panic("multiple running tasks");
    if (rpc.active && task[rpc.client].wait.state != T_REPLY) panic("exchange wait invariant");
    for (unsigned n = 0; n < ROLE_COUNT; ++n)
        if (restartable(n) && task[n].wait.state == T_DEAD && (!service[n].masked || service[n].ready))
            panic("dead service exposed");
    if (stats.completed != stats.replies + stats.timeout + stats.peer_died)
        panic("exchange completion accounting");
}

static bool complete(uint64_t token, int64_t status, const uint64_t *words, unsigned reason)
{
    unsigned client;
    if (!exchange_finish(&rpc, token, epoch, &client)) return false;
    if (task[client].wait.state != T_REPLY) panic("double completion");
    for (unsigned n = 0; n < 4; ++n) task[client].frame->x[n + 1] = words ? words[n] : 0;
    wake(client, status);
    trace("%s token=%lu to=%u", reason == 0 ? "reply" : reason == 1 ? "timeout" : "peer_died", token, client);
    ++stats.completed;
    if (reason == 0) ++stats.replies;
    else if (reason == 1) ++stats.timeout;
    else ++stats.peer_died;
    return true;
}

static void expire(uint64_t now)
{
    for (unsigned n = 0; n < ROLE_COUNT; ++n) {
        if (!state_due(&task[n].wait, now)) continue;
        switch (task[n].wait.state) {
        case T_SLEEP: ++stats.sleep_wake; wake(n, E_OK); break;
        case T_REPLY:
            if (!complete(rpc.token, E_TIMEOUT, NULL, 1)) panic("timeout exchange missing");
            break;
        case T_NTFN: ++stats.device_timeout; wake(n, E_TIMEOUT); break;
        case T_RECV: wake(n, E_TIMEOUT); break;
        case T_DEATH: wake(n, E_TIMEOUT); break;
        default: panic("deadline without wait");
        }
    }
}

static void arm_timer(void)
{
    uint64_t next = timer_now() + frequency / 200; /* 最長 5 ms time slice。 */
    for (unsigned n = 0; n < ROLE_COUNT; ++n)
        if (task[n].wait.deadline && task[n].wait.deadline < next) next = task[n].wait.deadline;
    timer_set(next);
}

static struct trap *schedule(bool rotate)
{
    unsigned previous = current, chosen = IDLE;
    if (task[current].wait.state == T_RUNNING) move(current, T_READY, 0);
    if (isolation() && !rotate && task[previous].wait.state == T_READY) chosen = previous;
    else if (isolation()) {
        for (unsigned step = 1; step <= ROLE_COUNT; ++step) {
            unsigned id = (previous + step) % ROLE_COUNT;
            if (task[id].wait.state == T_READY) { chosen = id; break; }
        }
    } else {
        (void)rotate;
        for (unsigned n = 0; n < ROLE_COUNT; ++n)
            if (task[n].wait.state == T_READY &&
                (chosen == IDLE || task[n].priority < task[chosen].priority)) chosen = n;
    }
    if (chosen != previous) trace("run role=%u", chosen);
    current = chosen;
    move(chosen, T_RUNNING, 0);
    invariant();
    if (chosen == IDLE) ++stats.idle;
    vm_activate(chosen == IDLE ? vm_kernel_root() : task[chosen].root);
    if (!isolation()) arm_timer();
    return task[chosen].frame;
}

static _Noreturn void idle_loop(void)
{
    for (;;) __asm__ volatile("wfi" ::: "memory");
}

/* 一次交給 root 一件事；note 只留最後一個值，不排隊。 */
static bool take_event(struct trap *f)
{
    unsigned role = 0;
    while (role < ROLE_COUNT && !(death_pending & (1u << role))) ++role;
    if (role == ROLE_COUNT && !note_pending) return false;
    bool died = role < ROLE_COUNT;
    f->x[1] = died ? task[role].instance : 0;
    f->x[2] = epoch;
    f->x[3] = died ? role : 0;
    f->x[4] = note;
    f->x[5] = !died;
    if (died) trace("told_root role=%u instance=%lu", role, task[role].instance);
    if (died) death_pending &= ~(1u << role);
    else note_pending = false;
    return true;
}
static void tell_root(void)
{
    if (task[ROLE_ROOT].wait.state == T_DEATH && take_event(task[ROLE_ROOT].frame)) wake(ROLE_ROOT, E_OK);
}

static void service_fault(unsigned id, struct trap *frame)
{
    struct service *s = &service[id];
    if (!isolation()) irq_disable(s->irq);
    s->masked = true;
    s->ready = false;
    s->bound = 0;
    s->died_at = timer_now();
    s->fault = (frame->esr >> 26) == 21 ? 0 : frame->far; /* 自己 EXIT 時沒有出錯的位址 */
    trace("irq_off role=%u why=death", id);
    if (id == ROLE_RTC) {
        ++stats.masked;
        /* 原 client 必須在 epoch 更新前以原 exchange identity 完成。 */
        if (rpc.active && !complete(rpc.token, E_PEER_DIED, NULL, 2)) panic("peer completion");
        if (epoch == UINT64_MAX) panic("endpoint epoch exhausted");
        ++epoch;
        trace("epoch now=%lu", epoch);
    } else if (rpc.active && rpc.client == id) panic("running client owns an exchange");
    task[id].pending = 0;
    move(id, T_DEAD, 0);
    death_pending |= 1u << id;
    kprintf("[DEATH] role=%u instance=%lu epoch=%lu esr=0x%lx far=0x%lx masked=1 device_pending=%u\n",
            id, task[id].instance, epoch, frame->esr, frame->far, (mmio_read(s->raw_status) & s->bit) != 0);
    trace("dead role=%u instance=%lu", id, task[id].instance);
    tell_root();
}

enum object_type { OBJ_ENDPOINT, OBJ_IRQ, OBJ_CONTROL };
enum rights { R_CALL = 1, R_RECV = 2, R_READY = 4, R_WAIT = 8, R_ACK = 16, R_RESTART = 32, R_DEATH = 64,
              R_STATUS = 128, R_NOTE = 256 };
static int capability(uint64_t handle, enum object_type type, unsigned right)
{
    enum object_type actual;
    unsigned available;
    if (handle == 1) { actual = OBJ_ENDPOINT; available = current == ROLE_RTC ? R_RECV | R_READY : R_CALL; }
    else if (handle == 2 && current == ROLE_RTC) { actual = OBJ_IRQ; available = R_WAIT | R_ACK; }
    else if (handle == 2 && current == ROLE_SHELL) { actual = OBJ_IRQ; available = R_WAIT | R_ACK | R_READY; }
    else if (handle == 3 && current == ROLE_ROOT) { actual = OBJ_CONTROL; available = R_RESTART | R_DEATH | R_STATUS; }
    else if (handle == 3 && current == ROLE_SHELL) { actual = OBJ_CONTROL; available = R_NOTE; } /* 只能留話 */
    else { ++stats.denied; return E_BAD_HANDLE; }
    if (actual != type) { ++stats.denied; return E_BAD_HANDLE; }
    if (!(available & right)) {
        ++stats.denied;
        trace("denied role=%u object=%u right=%u", current, type, right);
        return E_RIGHTS;
    }
    return E_OK;
}

static _Noreturn void report(uint64_t success, uint64_t code)
{
    if (success != 1) {
        console_mute(false);
        kprintf("[USER_FAIL] role=%u code=%lu\n", current, code);
        panic("user assertion");
    }
    invariant();
    if (isolation()) {
        if (current != ROLE_ROOT || task[2].wait.state != T_DEAD || !stats.invalid || !stats.bad_pointer)
            panic("isolation observations incomplete");
        ++stats.continued;
        kprintf("[ISOLATION] role=2 ec=%u far=0x%lx svc=%u invalid_syscall=%u bad_pointer=%u continued=%u\n",
            stats.fault_ec, stats.fault_far, stats.svc, stats.invalid, stats.bad_pointer, stats.continued);
    } else {
        kprintf("[SCHED] timer_irq=%u preemptions=%u sleep_wake=%u idle=%u invariants=1\n",
            stats.timer_irq, stats.preemptions, stats.sleep_wake, stats.idle);
        kprintf("[IPC] calls=%u replies=%u busy=%u timeout=%u stale=%u denied=%u completed=%u once=1\n",
            stats.calls, stats.replies, stats.busy, stats.timeout, stats.stale, stats.denied, stats.completed);
        kprintf("[RTC] alarm=%u irq=%u timeout=%u early=%u ack=%u ack_rejected=%u\n",
            stats.alarm, stats.irq, stats.device_timeout, stats.early, stats.ack, stats.ack_rejected);
        kprintf("[RESTART] count=%u peer_died=%u old_token=%u masked=%u resource_delta=%u\n",
            rtc->restarts, stats.peer_died, stats.old_token, stats.masked, vm_table_pages() - baseline_tables);
        if (test_id == CASE_PLAY)
            kprintf("[SHELL] restarts=%u keyboard_irq=%u\n", service[ROLE_SHELL].restarts, stats.keyboard);
    }
    kprintf("[TEST] CASE=%s PASS\n", test_name);
    test_exit(0);
}

static void syscall(struct trap *f)
{
    uint64_t nr = f->x[8], a[6];
    memcpy(a, f->x, sizeof(a));
    result(current, E_OK);
    ++stats.svc;
    if (!task[current].entered) {
        task[current].entered = true;
        kprintf("[TASK] role=%u el=0 instance=%lu\n", current, task[current].instance);
    }
    int error;
    uint64_t deadline;
    struct service *own = &service[current];
    switch (nr) {
    case SYS_YIELD: break;
    case SYS_LOG:
        if (a[1] > 256 || !vm_user_range(task[current].root, a[0], a[1], false)) {
            ++stats.bad_pointer; result(current, E_FAULT); break;
        }
        console_write((const char *)(uintptr_t)a[0], a[1]);
        break;
    case SYS_EXIT:
        if (restartable(current)) service_fault(current, f);
        else panic("fixed role exited");
        break;
    case SYS_SLEEP:
        deadline = deadline_ms(a[0]);
        if (!deadline) result(current, E_INVAL);
        else move(current, T_SLEEP, deadline);
        break;
    case SYS_CLOCK: f->x[1] = timer_now() / (frequency / 1000); break;
    case SYS_CALL:
        error = capability(a[0], OBJ_ENDPOINT, R_CALL);
        deadline = deadline_ms(a[1]);
        if (error) result(current, error);
        else if (!deadline) result(current, E_INVAL);
        else if (task[1].wait.state == T_DEAD) {
            trace("nobody by=%u op=%lu", current, a[2]);
            result(current, E_PEER_DIED);
        }
        else if (!rtc->ready) result(current, E_NOT_READY);
        else if (task[1].wait.state != T_RECV || rpc.active) { ++stats.busy; result(current, E_BUSY); }
        else {
            if (!exchange_open(&rpc, current, epoch)) { result(current, E_LIMIT); break; }
            ++stats.calls;
            if (a[2] == RTC_WAIT_ALARM) ++stats.alarm;
            task[1].frame->x[1] = rpc.token;
            for (unsigned n = 0; n < 4; ++n) task[1].frame->x[n + 2] = a[n + 2];
            trace("call by=%u token=%lu epoch=%lu op=%lu arg=%lu wait_ms=%lu", current, rpc.token, epoch, a[2], a[3], a[1]);
            wake(1, E_OK);
            move(current, T_REPLY, deadline);
        }
        break;
    case SYS_RECV:
        error = capability(a[0], OBJ_ENDPOINT, R_RECV);
        deadline = deadline_ms(a[1]);
        if (error) result(current, error);
        else if (!deadline) result(current, E_INVAL);
        else if (!rtc->ready) result(current, E_NOT_READY);
        else { trace("listen role=%u", current); move(current, T_RECV, deadline); }
        break;
    case SYS_REPLY:
        if (current != ROLE_RTC) { ++stats.denied; result(current, E_RIGHTS); }
        else if (!complete(a[0], E_OK, a + 1, 0)) {
            ++stats.stale;
            if (task[1].instance > 1) ++stats.old_token;
            trace("late token=%lu role=%u instance=%lu", a[0], current, task[current].instance);
            result(current, E_STALE);
        }
        break;
    case SYS_WAIT:
        error = capability(a[0], OBJ_IRQ, R_WAIT);
        deadline = deadline_ms(a[1]);
        if (error) result(current, error);
        else if (!deadline) result(current, E_INVAL);
        else if (!own->ready || own->bound != task[current].instance) result(current, E_NOT_READY);
        else if (task[current].pending) {
            stats.early += current == ROLE_RTC;
            f->x[1] = task[current].pending; task[current].pending = 0;
        } else {
            if (current == ROLE_RTC) trace("wait_irq role=%u", current);
            move(current, T_NTFN, deadline);
        }
        break;
    case SYS_IRQ_ACK:
        error = capability(a[0], OBJ_IRQ, R_ACK);
        if (error) result(current, error);
        else if (!own->ready || own->bound != task[current].instance) result(current, E_NOT_READY);
        else if (mmio_read(own->masked_status) & own->bit) {
            stats.ack_rejected += current == ROLE_RTC;
            result(current, E_BUSY);
        } else {
            task[current].pending = 0;
            irq_enable(own->irq); own->masked = false;
            trace("irq_on role=%u why=ack", current);
            stats.ack += current == ROLE_RTC;
        }
        break;
    case SYS_READY:
        error = capability(a[0], current == ROLE_SHELL ? OBJ_IRQ : OBJ_ENDPOINT, R_READY);
        if (error) result(current, error);
        else if (own->ready) result(current, E_BUSY);
        else if (current == ROLE_RTC && (mmio_read(plat.rtc_base + 0x10) || mmio_read(plat.rtc_base + 0x14)))
            result(current, E_NOT_READY);
        else {
            if (current == ROLE_SHELL) console_listen();
            own->bound = task[current].instance;
            own->ready = true;
            irq_enable(own->irq); own->masked = false;
            if (own->died_at) own->recover_us = (timer_now() - own->died_at) * 1000000 / frequency;
            trace("ready role=%u instance=%lu took_us=%lu", current, own->bound, own->recover_us);
        }
        break;
    case SYS_WAIT_DEATH:
        error = capability(a[0], OBJ_CONTROL, R_DEATH);
        deadline = deadline_ms(a[1]);
        if (error) result(current, error);
        else if (!deadline) result(current, E_INVAL);
        else if (!take_event(f)) move(current, T_DEATH, deadline);
        break;
    case SYS_RESTART:
        error = capability(a[0], OBJ_CONTROL, R_RESTART);
        if (error) result(current, error);
        else if (!restartable(a[1]) || !task[a[1]].root) result(current, E_INVAL); /* 沒載入的角色也不行 */
        else if (task[a[1]].wait.state != T_DEAD) result(current, E_BUSY);
        else if (death_pending & (1u << a[1])) {
            kprintf("[RESTART_WAIT] instance=%lu epoch=%lu\n", task[a[1]].instance, epoch);
            result(current, E_BUSY);
        }
        else if (service[a[1]].restarts == RESTART_LIMIT || task[a[1]].instance == UINT64_MAX) {
            kprintf("[RESTART_LIMIT] count=%u instance=%lu epoch=%lu\n",
                    service[a[1]].restarts, task[a[1]].instance, epoch);
            trace("limit role=%lu restarts=%u", a[1], service[a[1]].restarts);
            result(current, E_LIMIT);
        }
        else {
            unsigned id = (unsigned)a[1];
            if (!service[id].masked || (id == ROLE_RTC && rpc.active)) panic("restart before cleanup");
            ++task[id].instance;
            ++service[id].restarts;
            /* 此時在 root stack；要重建的角色的舊 stack 已不在使用中。 */
            load_role(id, false, a[2]);
            f->x[1] = task[id].instance;
            trace("rebuild role=%u instance=%lu", id, task[id].instance);
            kprintf("[REBUILD] instance=%lu epoch=%lu tables=%u role=%u\n",
                    task[id].instance, epoch, vm_table_pages(), id);
        }
        break;
    case SYS_STATUS:
        error = capability(a[0], OBJ_CONTROL, R_STATUS);
        if (error) result(current, error);
        else if (a[1] >= ROLE_COUNT) result(current, E_INVAL);
        else {
            f->x[1] = task[a[1]].wait.state != T_DEAD;
            f->x[2] = task[a[1]].instance;
            f->x[3] = service[a[1]].restarts;
            f->x[4] = service[a[1]].fault;
            f->x[5] = service[a[1]].recover_us;
        }
        break;
    case SYS_NOTE:
        error = capability(a[0], OBJ_CONTROL, R_NOTE);
        if (error) result(current, error);
        else { note = a[1]; note_pending = true; tell_root(); }
        break;
    case SYS_REPORT: report(a[0], a[1]);
    default: ++stats.invalid; result(current, E_NOSYS); break;
    }
}

struct trap *task_exception(struct trap *frame, unsigned kind)
{
    struct task *t = &task[current];
    uintptr_t address = (uintptr_t)frame;
    if (address < (uintptr_t)stacks[current] || address + sizeof(*frame) > (uintptr_t)stacks[current] + KSTACK_SIZE)
        panic("trap stack range");
    t->frame = frame;
    if (!isolation()) expire(timer_now()); /* deadline 相等時 timeout 優先。 */
    if (kind == 1) {
        uint32_t id = irq_acknowledge();
        if (id == plat.timer_irq) {
            timer_stop();
            ++stats.timer_irq;
            if (current != ROLE_ROOT && task[0].wait.state == T_READY && current != IDLE)
                ++stats.preemptions;
            irq_eoi(id);
        } else if (id == plat.rtc_irq || (plat.uart_irq && id == plat.uart_irq)) {
            unsigned role = id == plat.rtc_irq ? ROLE_RTC : ROLE_SHELL;
            struct task *owner = &task[role];
            irq_disable(id); service[role].masked = true;
            trace("irq role=%u", role);
            if (role == ROLE_RTC) ++stats.irq; else ++stats.keyboard;
            irq_eoi(id);
            if (service[role].ready && service[role].bound == owner->instance && owner->wait.state != T_DEAD) {
                owner->pending |= IRQ_BIT;
                if (owner->wait.state == T_NTFN) {
                    owner->frame->x[1] = owner->pending; owner->pending = 0;
                    wake(role, E_OK);
                }
            }
        } else if (id < 1020) { irq_eoi(id); panic("unbound IRQ"); }
    } else if (kind == 0 && (frame->spsr & 15) == 0 && (frame->esr >> 26) == 21) {
        syscall(frame);
    } else if (kind == 0 && (frame->spsr & 15) == 0) {
        trace("fault role=%u instance=%lu esr=0x%lx far=0x%lx elr=0x%lx", current, t->instance, frame->esr, frame->far, frame->elr);
        kprintf("[FAULT] role=%u instance=%lu esr=0x%lx far=0x%lx elr=0x%lx\n",
                current, t->instance, frame->esr, frame->far, frame->elr);
        if (isolation() && current == ROLE_CLIENT) {
            stats.fault_ec = (unsigned)(frame->esr >> 26);
            stats.fault_far = stats.fault_ec == 7 ? 0 : frame->far;
            move(current, T_DEAD, 0);
        } else if (restartable(current)) service_fault(current, frame);
        else panic("unrecoverable user role");
    } else {
        console_mute(false);
        kprintf("[KERNEL_FAULT] kind=%u esr=0x%lx far=0x%lx elr=0x%lx spsr=0x%lx\n",
                kind, frame->esr, frame->far, frame->elr, frame->spsr);
        panic("unexpected EL1 exception");
    }
    return schedule(kind != 0 || (frame->esr >> 26) != 21 || frame->x[8] == SYS_YIELD);
}

void tasks_start(const char *name)
{
    static const struct { const char *name; unsigned id; } cases[] = {
        {"p2-mmio", CASE_P2_MMIO}, {"p2-text", CASE_P2_TEXT}, {"p2-stack", CASE_P2_STACK},
        {"p2-kernel", CASE_P2_KERNEL}, {"p2-xn", CASE_P2_XN}, {"p2-fp", CASE_P2_FP},
        {"p3-sched", CASE_P3_SCHED}, {"p3-idle", CASE_P3_IDLE}, {"p4-ipc", CASE_P4_IPC},
        {"p5-rtc", CASE_P5_RTC}, {"p5-timeout", CASE_P5_TIMEOUT}, {"p5-early", CASE_P5_EARLY},
        {"p5-client-timeout", CASE_P5_CLIENT_TIMEOUT},
        {"p6-restart", CASE_P6_RESTART}, {"p6-pending", CASE_P6_PENDING}, {"p6-exit", CASE_P6_EXIT},
        {"p6-event", CASE_P6_EVENT},
        {"p7-regression", CASE_P7_REGRESSION}, {"p7-demo", CASE_P7_DEMO},
        {"p7-limit", CASE_P7_LIMIT},
        {"play", CASE_PLAY}, {"p8-play", CASE_PLAY}, /* 同一套程式；p8-play 另外印核心紀錄 */
        {"play-web", CASE_PLAY}, /* 另外送出事件，給網頁畫 */
    };
    for (size_t n = 0; n < sizeof(cases) / sizeof(cases[0]); ++n)
        if (!strcmp(name, cases[n].name)) test_id = cases[n].id;
    if (!test_id) panic("unknown test case");
    test_name = name;
    extern char __image_end[];
    uint64_t end = FRAME_BASE + ROLE_COUNT * ROLE_BYTES;
    if (FRAME_BASE < (uintptr_t)__image_end || end > plat.ram_base + plat.ram_size ||
        (FRAME_BASE < boot_fdt + plat.dtb_size && boot_fdt < end))
        panic("role frame reservation overlaps");
    __asm__ volatile("msr cpacr_el1, xzr; isb" ::: "memory");
    frequency = timer_frequency();
    if (frequency < 1000 || frequency > UINT64_C(10000000000)) panic("counter frequency range");
    if (!isolation()) irq_init(&plat);
    *rtc = (struct service){.masked_status = plat.rtc_base + 0x18, .raw_status = plat.rtc_base + 0x14,
                            .irq = plat.rtc_irq, .bit = 1, .masked = true};
    service[ROLE_SHELL] = (struct service){.masked_status = plat.uart_base + 0x40, .raw_status = plat.uart_base + 0x3c,
                                           .irq = plat.uart_irq, .bit = 1u << 4, .masked = true};
    bool play = test_id == CASE_PLAY;
    if (play && !plat.uart_irq) panic("UART IRQ missing");
    bool web = !strcmp(name, "play-web");
    if (web) trace_open(frequency);
    for (unsigned n = 0; n < ROLE_COUNT; ++n) {
        task[n].instance = 1;
        task[n].priority = n;
        /* client 與 shell 只載入一個：測試情境由 client 發問，互動時由 shell。 */
        if (n == (play ? ROLE_CLIENT : ROLE_SHELL)) move(n, T_DEAD, 0);
        else load_role(n, true, web ? NOTE_REAL | NOTE_WEB : 0);
    }
    task[IDLE].frame = (struct trap *)(void *)(stacks[IDLE] + KSTACK_SIZE - sizeof(struct trap));
    task[IDLE].frame->elr = (uintptr_t)idle_loop;
    task[IDLE].frame->spsr = 0x345;
    move(IDLE, T_READY, 0);
    baseline_tables = vm_table_pages();
    /* 從 boot stack 進入第一個 task；之後每個 trap 都在該 task 的 stack。 */
    current = ROLE_CLIENT;
    enter_frame(schedule(true));
}
