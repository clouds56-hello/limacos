import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { temporary } from "../core/process";
import { root } from "../core/runtime";

test.skipIf(!Bun.which("cc"))("DeepHUD retries one specific ARM64 thread-list failure on its own task", () => {
  temporary(dir => {
    const source = join(dir, "threads.c");
    writeFileSync(source, `#include <assert.h>
#include <string.h>
static const char *name;
static const char *getprogname(void) { return name; }
#include "deephud-threads.h"

unsigned mach_task_self_ = 11;
static unsigned calls, delays, port, list[] = {21, 22};
static int replies[2];
int task_threads(unsigned task, unsigned **threads, unsigned *count) {
    assert(task == port && calls < 2 && delays == calls);
    int result = replies[calls++];
    if (!result) { *threads = list; *count = 2; }
    return result;
}
int usleep(unsigned delay) {
    assert(calls == 1 && !delays && delay == 1000);
    ++delays;
    return 0;
}
static void check(const char *program, unsigned task, int first, int second, unsigned expected) {
    name = program;
    port = task;
    replies[0] = first;
    replies[1] = second;
    calls = delays = 0;
    unsigned *threads = 0, count = 0;
    int result = deepHudThreads(task, &threads, &count);
    assert(calls == expected && delays == expected - 1 && result == replies[expected - 1]);
    if (!result) assert(threads == list && count == 2);
    else assert(!threads && !count);
}
int main(void) {
    const int error = 0x1000440c;
    check("deephud", 11, 0, error, 1);
    check("deephud", 11, 0x1000400c, 0, 1);
    check("deephud", 12, error, 0, 1);
    check("helper", 11, error, 0, 1);
    check(0, 11, error, 0, 1);
    check("deephud", 11, error, 0, 2);
    check("deephud", 11, error, error, 2);
    check("deephud", 11, error, 5, 2);
}`);
    const program = join(dir, "threads");
    const compile = Bun.spawnSync(["cc", "-std=c11", "-Wall", "-Wextra", "-Werror", "-I", join(root, "compat/tauri"),
      source, "-o", program]);
    expect(compile.exitCode).toBe(0);
    expect(Bun.spawnSync([program]).exitCode).toBe(0);
  });
});
