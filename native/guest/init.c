// PID 1 for the disposable ARM64 Linux guest. The host supplies one verified
// executable, a working tree and NUL-separated argument vectors in the initrd.
// Tests use only the guest console. Interactive runs add a separate display
// port. No shell parses the cases.
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <grp.h>
#include <linux/openat2.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mount.h>
#include <sys/reboot.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <sys/utsname.h>
#include <sys/wait.h>
#include <unistd.h>

#define HOME "/guest"
#define APP "/input/program"
#define WORKER "/input/worker/testing/desktop-worker.ts"
#define SESSION "/usr/bin/mac-runner-session"
#define VIEWER "/usr/bin/mac-runner-display"
#define MAX_DATA 65536
#define MAX_TRANSFER (64 * 1024 * 1024)
#define MAX_ARGS 128

static void fail(const char *why) {
    perror(why);
    _exit(125);
}

static void write_file(const char *path, const char *text) {
    FILE *f = fopen(path, "w");
    if (!f || fputs(text, f) == EOF || fclose(f) != 0) fail("write guest configuration");
}

static int wait_child(pid_t child) {
    if (child < 0) fail("fork");
    for (;;) {
        int status;
        pid_t pid = waitpid(-1, &status, 0);
        if (pid == -1 && errno != EINTR) fail("wait");
        if (pid != child) continue; // PID 1 also reaps orphaned processes.
        if (WIFSIGNALED(status) && WTERMSIG(status) == SIGALRM) {
            puts("MR1 TIMEOUT");
            return 124;
        }
        return WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
    }
}

static void redirect(const char *path, int stream) {
    int fd = open(path, O_WRONLY | O_TRUNC | O_CREAT | O_NOFOLLOW, 0600);
    if (fd < 0 || dup2(fd, stream) < 0) fail("redirect");
    close(fd);
}

static int run(char *const argv[], int capture, unsigned timeout_ms) {
    pid_t child = fork();
    if (child == 0) {
        if (capture) {
            redirect(HOME "/stdout", STDOUT_FILENO);
            redirect(HOME "/stderr", STDERR_FILENO);
        }
        if (timeout_ms) {
            struct itimerval timer = { .it_value = {
                .tv_sec = timeout_ms / 1000, .tv_usec = (timeout_ms % 1000) * 1000,
            }};
            if (setitimer(ITIMER_REAL, &timer, NULL)) fail("guest timer");
        }
        execvp(argv[0], argv);
        fail("exec");
    }
    return wait_child(child);
}

static size_t read_stream(FILE *f, unsigned char *data, size_t limit) {
    if (!f) fail("open guest file");
    size_t size = fread(data, 1, limit, f);
    if (ferror(f) || fgetc(f) != EOF || fclose(f)) fail("read guest file or size limit");
    return size;
}

static size_t read_file(const char *path, unsigned char *data, size_t limit) {
    return read_stream(fopen(path, "rb"), data, limit);
}

// Only return ordinary files inside the guest's working directory. Avoid
// following symlinks in any component or blocking on a named pipe.
static FILE *open_output(const char *name, size_t limit, size_t *length) {
    struct open_how how = {
        .flags = O_RDONLY | O_NONBLOCK | O_CLOEXEC,
        .resolve = RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_XDEV,
    };
    struct stat st;
    int fd = syscall(SYS_openat2, AT_FDCWD, name, &how, sizeof(how));
    if (fd < 0 || fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_size < 0 || st.st_size > (off_t)limit) {
        puts("MR1 OUTPUT ERROR");
        exit(1);
    }
    if (length) *length = (size_t)st.st_size;
    FILE *file = fdopen(fd, "rb");
    if (!file) fail("open output");
    return file;
}

// The staged CLI returns media through a dedicated virtio port. Keep file
// names on the host and put only the ordered lengths on the text console.
static void transfer_file(FILE *port, unsigned index, const char *name, size_t *remaining) {
    size_t length;
    FILE *file = open_output(name, *remaining, &length);
    unsigned char data[MAX_DATA];
    for (size_t left = length; left;) {
        size_t n = left < sizeof(data) ? left : sizeof(data);
        if (fread(data, 1, n, file) != n || fwrite(data, 1, n, port) != n)
            fail("transfer guest output");
        left -= n;
    }
    if (fgetc(file) != EOF || ferror(file) || fclose(file)) fail("guest output changed");
    *remaining -= length;
    printf("MR1 BYTES %u %zu\n", index, length);
}

// Hex keeps stdout, stderr and small automated test outputs transparent
// to the serial console's line discipline.
static void emit(const char *type, unsigned index, const char *path) {
    unsigned char data[MAX_DATA];
    size_t n = !strcmp(type, "FILE") ? read_stream(open_output(path, sizeof(data), NULL), data, sizeof(data))
                                    : read_file(path, data, sizeof(data));
    printf("MR1 %s %u %zu ", type, index, n);
    for (size_t i = 0; i < n; ++i) printf("%02x", data[i]);
    puts("");
}

static int output_count(void) {
    DIR *dir = opendir("out");
    if (!dir && (errno == ENOENT || errno == ENOTDIR)) return 0;
    if (!dir) fail("output directory");
    int count = 0;
    struct dirent *item;
    while ((item = readdir(dir)) != NULL) {
        if (strcmp(item->d_name, ".") && strcmp(item->d_name, "..")) ++count;
    }
    closedir(dir);
    return count;
}

// Tests supply the automation worker. Interactive images contain the native
// session supervisor. Xvfb and the session bus both live inside the VM.
static int has_desktop(void) {
#ifdef AUTOMATED_DESKTOP
    return access(WORKER, R_OK) == 0;
#else
    return access(SESSION, X_OK) == 0;
#endif
}

static void start_display(void) {
    if (setenv("DISPLAY", ":1", 1) || setenv("LANG", "C.UTF-8", 1) ||
        setenv("XDG_CACHE_HOME", HOME, 1) || setenv("LIBGL_ALWAYS_SOFTWARE", "1", 1) ||
        setenv("GALLIVM_PERF", "nopt", 1) || setenv("LP_NUM_THREADS", "2", 1) ||
        setenv("MAC_RUNNER_ARM_GUEST", "1", 1)) fail("display environment");
    pid_t server = fork();
    if (server < 0) fail("fork");
    if (server == 0) {
        execlp("Xvfb", "Xvfb", ":1", "-screen", "0", "1280x800x24",
               "-nolisten", "tcp", "-ac", "-noreset", NULL);
        fail("Xvfb");
    }
    for (int i = 0; i < 300; ++i) {
        if (!access("/tmp/.X11-unix/X1", F_OK)) return;
        usleep(100000);
    }
    fail("X display");
}

static int run_case(unsigned index, const char *file, int desktop) {
    unsigned char data[MAX_DATA];
    size_t size = read_file(file, data, sizeof(data));
    char *argv[MAX_ARGS + 5] = {"darling", "exec", APP};
    unsigned first = 3;
    if (desktop) {
        argv[0] = "dbus-run-session";
        argv[1] = "--";
#ifdef AUTOMATED_DESKTOP
        argv[2] = "bun";
        argv[3] = WORKER;
        first = 4;
#else
        argv[2] = SESSION;
#endif
    }
    unsigned count = first;
    // Four little-endian bytes followed by the argument vector.
    unsigned timeout;
    if (size < sizeof(timeout)) fail("case header");
    memcpy(&timeout, data, sizeof(timeout));
    for (size_t i = sizeof(timeout); i < size;) {
        if (count == MAX_ARGS + first || data[size - 1] != 0) fail("argument vector");
        argv[count++] = (char *)&data[i];
        i += strlen((char *)&data[i]) + 1;
    }
    int status = run(argv, 1, timeout);
    if (desktop && status) {
        emit("DESKTOP", index, HOME "/stderr");
        exit(1);
    }
    printf("MR1 CASE %u %d %d\n", index, status, output_count());
    emit("STDOUT", index, HOME "/stdout");
    emit("STDERR", index, HOME "/stderr");
    return status;
}

static int workload(void) {
    // Open the root-owned port before dropping privileges. No process
    // launched by exec can inherit or reopen this descriptor.
    FILE *port = NULL;
    if (!access("/input/transfer", F_OK)) {
        const char *device = "/dev/vport0p1";
        for (int i = 0; i < 100 && access(device, F_OK); ++i) usleep(50000);
        int fd = open(device, O_WRONLY | O_CLOEXEC);
        if (fd < 0 || !(port = fdopen(fd, "wb"))) fail("file transfer channel");
    }
    if (setgroups(0, NULL) || setgid(1000) || setuid(1000) || chdir(HOME)) fail("guest identity");
    int input = open("/dev/null", O_RDONLY);
    if (input < 0 || dup2(input, STDIN_FILENO) < 0) fail("guest input");
    close(input);
    if (clearenv() ||
        setenv("PATH", "/arm64/bin:/bin:/sbin:/usr/bin:/usr/sbin", 1) ||
        setenv("HOME", HOME, 1) || setenv("USER", "guest", 1) ||
        setenv("XDG_RUNTIME_DIR", HOME, 1) || setenv("DPREFIX", HOME "/prefix", 1) ||
        setenv("DARLING_NONROOT", "1", 1) || setenv("TZ", "UTC", 1) || setenv("LANG", "C", 1))
        fail("guest environment");
    int desktop = has_desktop();
    if (desktop) start_display();
    if (run((char *[]){"cp", "-R", "/input/work", "work", NULL}, 0, 0) || chdir("work"))
        fail("work directory");
    if (run((char *[]){"darling", "--help", NULL}, 1, 0)) fail("prefix setup");
    int arch = run((char *[]){"darling", "shell", "uname", "-m", NULL}, 1, 0);
    emit("MACHINE", 0, HOME "/stdout");
    if (arch) {
        emit("ERROR", 0, HOME "/stderr");
        return arch;
    }
    if (desktop && access("/input/thread-check", X_OK) == 0 &&
        run((char *[]){"darling", "exec", "/input/thread-check", NULL}, 1, 60000)) {
        emit("ERROR", 0, HOME "/stderr");
        return 1;
    }

    if (desktop && !access("/input/lib", R_OK) &&
        (run((char *[]){"mkdir", "-p", HOME "/prefix/usr/local", NULL}, 0, 0) ||
        run((char *[]){"cp", "-R", "/input/lib", HOME "/prefix/usr/local/", NULL}, 0, 0)))
        fail("desktop libraries");
    char path[64];
    unsigned i = 0;
    int status = 0;
    for (; ; ++i) {
        snprintf(path, sizeof(path), "/input/case-%u", i);
        if (access(path, F_OK)) break;
        if (desktop && i && run((char *[]){"darling", "--help", NULL}, 1, 0)) fail("reopen prefix");
        status = run_case(i, path, desktop);
    }
    // The desktop worker shuts down Darling before checking saved state.
    if (!desktop && run((char *[]){"darling", "shutdown", NULL}, 0, 0)) fail("Darling shutdown");

    FILE *files = fopen("/input/outputs", "r");
    if (!files) fail("output manifest");
    char name[256];
    unsigned index = 0;
    size_t remaining = MAX_TRANSFER;
    while (fgets(name, sizeof(name), files)) {
        // Preserve an individual command's failure and diagnostics even
        // if the requested output was never created.
        if (i == 1 && status) {
            puts("MR1 SKIP FILES");
            break;
        }
        if (!strchr(name, '\n')) fail("invalid output name");
        name[strcspn(name, "\n")] = 0;
        if (port) transfer_file(port, index++, name, &remaining);
        else emit("FILE", index++, name);
    }
    if (port && fclose(port)) fail("close file transfer");
    fclose(files);
    return 0;
}

static int boot(void) {
    struct utsname system;
    if (uname(&system) || strcmp(system.machine, "aarch64")) return 1;
    if (mount("proc", "/proc", "proc", 0, NULL) || mount("sysfs", "/sys", "sysfs", 0, NULL))
        return 1;
    mkdir("/dev/pts", 0755);
    mkdir("/dev/shm", 01777);
    if (mount("devpts", "/dev/pts", "devpts", 0, "mode=0620,ptmxmode=0666") ||
        mount("tmpfs", "/dev/shm", "tmpfs", 0, "mode=1777")) return 1;
    mkdir("/run", 0755);
    mkdir("/tmp", 01777);
    if (chmod("/tmp", 01777) || mkdir(HOME, 0700) || chown(HOME, 1000, 1000)) return 1;
    write_file("/etc/passwd", "root:x:0:0:root:/root:/bin/sh\nguest:x:1000:1000:guest:" HOME ":/bin/sh\n");
    write_file("/etc/group", "root:x:0:\nguest:x:1000:\n");
    write_file("/etc/hosts", "127.0.0.1 localhost\n");
    if (has_desktop()) {
        if (!access(VIEWER, X_OK)) {
            // Only grant the guest account access to this dedicated port.
            const char *port = "/dev/vport0p1";
            for (int i = 0; i < 100 && access(port, F_OK); ++i) usleep(50000);
            if (chmod(port, 0600) || chown(port, 1000, 1000)) fail("display channel");
            puts("MR-DISPLAY linux");
        }
        if (mkdir("/tmp/.X11-unix", 01777) || chmod("/tmp/.X11-unix", 01777)) return 1;
        // D-Bus needs a machine ID. Generate one from the guest's boot UUID.
        unsigned char uuid[40];
        size_t n = read_file("/proc/sys/kernel/random/boot_id", uuid, sizeof(uuid));
        char id[34] = {0};
        size_t j = 0;
        for (size_t i = 0; i < n && j < 32; ++i) if (uuid[i] != '-') id[j++] = uuid[i];
        if (j != 32) return 1;
        id[j] = '\n';
        write_file("/etc/machine-id", id);
    }
    pid_t child = fork();
    if (child == 0) exit(workload());
    return wait_child(child);
}

int main(void) {
    if (getpid() != 1) return 1;
    if (mount("devtmpfs", "/dev", "devtmpfs", 0, NULL)) return 1;
    int console = open("/dev/console", O_RDWR);
    if (console < 0) return 1;
    for (int fd = 0; fd < 3; ++fd) if (dup2(console, fd) < 0) return 1;
    setvbuf(stdout, NULL, _IOLBF, 0);
    int status = boot();
    printf("MR1 END %d\n", status);
    reboot(RB_POWER_OFF);
    return 1;
}
