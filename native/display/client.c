// Guest side of interactive ARM64 sessions. This process runs with the
// same unprivileged identity as the app. It never sees the host X server.
#define _GNU_SOURCE
#include "protocol.h"
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/extensions/XTest.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

static Display *display;
static Window window;
static int port;
static unsigned char keys[256], buttons[8];

static void fail(const char *what) {
    fprintf(stderr, "ARM64 display: %s\n", what);
    exit(1);
}

// A window can be destroyed between any two X requests. Let the session
// worker collect the actual app exit status in that case.
static int xerror(Display *d, XErrorEvent *event) {
    (void)d;
    if (event->error_code == BadWindow || event->error_code == BadDrawable) _exit(0);
    fail("X request failed");
    return 0;
}

static void send_bytes(const void *data, size_t left) {
    const unsigned char *p = data;
    while (left) {
        ssize_t n = write(port, p, left);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) fail("write failed");
        p += n;
        left -= n;
    }
}

// Xvfb has no window manager. An app can move its main window partly off
// screen during a drag or resize. Keep the whole client area accessible to
// both XGetImage and the window-relative pointer events.
static void locate(XWindowAttributes *attr, int *x, int *y) {
    Window child;
    for (int moves = 0; ; ++moves) {
        if (!XGetWindowAttributes(display, window, attr) || attr->depth != 24 ||
            attr->width <= 0 || attr->width > MAX_WIDTH || attr->height <= 0 || attr->height > MAX_HEIGHT)
            fail("unsupported window bounds or depth");
        if (attr->map_state != IsViewable) exit(0);
        if (!XTranslateCoordinates(display, window, attr->root, 0, 0, x, y, &child))
            fail("cannot locate window on private display");
        int right = MAX_WIDTH - attr->width, bottom = MAX_HEIGHT - attr->height;
        int left = *x < 0 ? 0 : *x > right ? right : *x;
        int top = *y < 0 ? 0 : *y > bottom ? bottom : *y;
        if (left == *x && top == *y) return;
        if (moves == 2) fail("cannot keep window on private display");
        // The move is relative to the parent, while the capture uses root
        // coordinates. Re-read after moving in case the size also changed.
        XMoveWindow(display, window, attr->x + left - *x, attr->y + top - *y);
    }
}

// A single frame stays in flight. A new screen read requires an explicit
// request, so a slow or minimized viewer cannot queue unlimited pixels.
static void frame(void) {
    XWindowAttributes attr;
    int x, y;
    locate(&attr, &x, &y);
    FrameHeader header = { FRAME_MAGIC, attr.width, attr.height, 4u * attr.width * attr.height };
    // XGetImage on a window has undefined pixels wherever a tooltip or
    // another popup obscures it. Read its visible rectangle from Xvfb.
    XImage *image = XGetImage(display, attr.root, x, y, attr.width, attr.height, AllPlanes, ZPixmap);
    if (!image || image->bits_per_pixel != 32 || image->bytes_per_line != attr.width * 4 ||
        image->byte_order != LSBFirst || image->red_mask != 0xff0000 ||
        image->green_mask != 0xff00 || image->blue_mask != 0xff)
        fail("unsupported X image format");
    send_bytes(&header, sizeof(header));
    send_bytes(image->data, header.bytes);
    XDestroyImage(image);
}

static void pointer(InputEvent event) {
    int x, y;
    Window child;
    if (event.x >= MAX_WIDTH || event.y >= MAX_HEIGHT ||
        !XTranslateCoordinates(display, window, DefaultRootWindow(display), event.x, event.y, &x, &y, &child))
        fail("invalid pointer position");
    XTestFakeMotionEvent(display, DefaultScreen(display), x, y, CurrentTime);
    if (event.type != MOVE) {
        if (event.code < 1 || event.code > 7) fail("invalid mouse button");
        buttons[event.code] = event.type == PRESS;
        XTestFakeButtonEvent(display, event.code, buttons[event.code], CurrentTime);
    }
}

static void input(InputEvent event) {
    switch (event.type) {
        case REQUEST:
            frame();
            return;
        case MOVE: case PRESS: case RELEASE:
            pointer(event);
            break;
        case KEY_DOWN: case KEY_UP:
            if (event.code < 8 || event.code > 255) fail("invalid keycode");
            keys[event.code] = event.type == KEY_DOWN;
            XTestFakeKeyEvent(display, event.code, keys[event.code], CurrentTime);
            break;
        case RESET_INPUT:
            for (unsigned i = 1; i <= 7; ++i) if (buttons[i]) {
                XTestFakeButtonEvent(display, i, False, CurrentTime);
                buttons[i] = 0;
            }
            for (unsigned i = 8; i <= 255; ++i) if (keys[i]) {
                XTestFakeKeyEvent(display, i, False, CurrentTime);
                keys[i] = 0;
            }
            break;
        default:
            fail("unrecognized input");
    }
    XFlush(display);
}

int main(int argc, char **argv) {
    if (argc != 2) return 2;
    char *end;
    window = strtoul(argv[1], &end, 10);
    if (!window || *end) return 2;
    port = open("/dev/vport0p1", O_RDWR | O_CLOEXEC);
    if (port < 0) fail("cannot open private port");
    display = XOpenDisplay(NULL);
    int event, error, major, minor;
    if (!display || !XTestQueryExtension(display, &event, &error, &major, &minor)) fail("XTEST unavailable");
    XSetErrorHandler(xerror);
    frame();
    for (;;) {
        InputEvent object;
        size_t pos = 0;
        while (pos < sizeof(object)) {
            ssize_t n = read(port, (unsigned char *)&object + pos, sizeof(object) - pos);
            if (n < 0 && errno == EINTR) continue;
            if (n <= 0) return 1;
            pos += n;
        }
        input(object);
    }
}
