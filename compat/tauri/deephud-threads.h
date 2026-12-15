// The pinned ARM64 Darling build can fail a thread-list reply while
// libobjc collects its method caches. The caller aborts on any error.
extern int task_threads(unsigned task, unsigned **threads, unsigned *count);
extern unsigned mach_task_self_;
extern int usleep(unsigned microseconds);

static int deepHudThreads(unsigned task, unsigned **threads, unsigned *count) {
    const int receiveBodyVmError = 0x1000440c; // MACH_RCV_BODY_ERROR | MACH_MSG_VM_KERNEL
    int result = task_threads(task, threads, count);
    if (result != receiveBodyVmError || task != mach_task_self_) return result;
    const char *name = getprogname();
    if (!name || strcmp(name, "deephud")) return result;

    // Repeat the read once. Always return the kernel's actual list or error.
    usleep(1000);
    return task_threads(task, threads, count);
}
