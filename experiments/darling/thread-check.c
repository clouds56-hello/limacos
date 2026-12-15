// Built for ARM64 macOS and run inside the pinned Linux guest. Verify the
// thread-specific data lookup used by our private WebKit copies.
extern long __darling_tsd_slot_offset;
extern void *sys_thread_get_tsd_base(void);
extern int pthread_create(void **, const void *, void *(*)(void *), void *);
extern int pthread_join(void *, void **);
extern long write(int, const void *, unsigned long);

static void *check(void *other) {
    char *thread;
    __asm__("mrs %0, tpidr_el0" : "=r"(thread));
    if (__darling_tsd_slot_offset != 392) return 0;
    void *base = *(void **)(thread + 392);
    if (!base || base == other || base != sys_thread_get_tsd_base()) return 0;
    return base;
}

int main(void) {
    void *base = check(0);
    void *thread = 0, *second = 0;
    if (base && !pthread_create(&thread, 0, check, base) &&
        !pthread_join(thread, &second) && second) return 0;
    static const char message[] = "ARM64 Darling thread layout does not match the WebKit profile\n";
    write(2, message, sizeof(message) - 1);
    return 1;
}
