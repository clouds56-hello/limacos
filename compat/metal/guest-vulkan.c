// Linux side of the Flutter profiles. The pinned Indium build looks up
// Vulkan entry points through vkGetInstanceProcAddr. Some of its one-second
// fence waits time out compiling shaders under QEMU or native CPU contention.
// Retry only that timeout, returning the actual result of the second wait.
#include <dlfcn.h>
#include <stdint.h>
#include <string.h>
#include <stdatomic.h>

typedef void (*Function)(void);
typedef Function (*Lookup)(void *, const char *);
typedef int (*Wait)(void *, uint32_t, void *const *, uint32_t, uint64_t);
static Lookup lookup;
static _Atomic(Wait) waitForFences;

__attribute__((constructor))
static void load(void) {
    void *driver = dlopen("libvulkan-guest-driver.so.1", RTLD_NOW | RTLD_LOCAL);
    if (driver) lookup = (Lookup)dlsym(driver, "vkGetInstanceProcAddr");
}

static int waitForTranslatedWork(void *device, uint32_t count, void *const *fences,
                                 uint32_t all, uint64_t timeout) {
    const uint64_t second = 1000000000ULL;
    const int vkTimeout = 2;
    Wait wait = atomic_load(&waitForFences);
    int status = wait(device, count, fences, all, timeout);
    if (status == vkTimeout && timeout == second) return wait(device, count, fences, all, 60 * second);
    return status;
}

Function vkGetInstanceProcAddr(void *instance, const char *name) {
    if (!lookup) return NULL;
    Function actual = lookup(instance, name);
    if (!actual || strcmp(name, "vkWaitForFences")) return actual;
    Wait previous = NULL;
    if (!atomic_compare_exchange_strong(&waitForFences, &previous, (Wait)actual) &&
        previous != (Wait)actual) return actual;
    return (Function)waitForTranslatedWork;
}
