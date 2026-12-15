// Run on a private display with the same dimensions as the ARM64 guest.
// cc -std=c11 -Wall -Wextra -Werror tests/verify-display.c -lXtst -lX11 -o dist/verify-display
// xvfb-run -a -s "-screen 0 1280x800x24 -nolisten tcp" dist/verify-display
#define main display_client_main
#include "../native/display/client.c"
#undef main
#include <assert.h>

static void check(int left, int top, unsigned width, unsigned height) {
    FILE *output = tmpfile();
    assert(output);
    port = fileno(output);
    frame();
    FrameHeader header;
    assert(pread(port, &header, sizeof(header), 0) == sizeof(header));
    assert(header.magic == FRAME_MAGIC && header.width == width && header.height == height);
    assert(header.bytes == 4 * width * height);
    assert(lseek(port, 0, SEEK_END) == (off_t)(sizeof(header) + header.bytes));
    fclose(output);

    // The bottom-right pixel must still receive input after a move.
    input((InputEvent){ PRESS, width - 1, height - 1, 1 });
    Window root, child;
    int x, y, local_x, local_y;
    unsigned mask;
    assert(XQueryPointer(display, window, &root, &child, &x, &y, &local_x, &local_y, &mask));
    assert(mask & Button1Mask);
    assert(local_x == (int)width - 1 && local_y == (int)height - 1);
    assert(x == left + local_x && y == top + local_y);
    input((InputEvent){ RELEASE, width - 1, height - 1, 1 });
    assert(XQueryPointer(display, window, &root, &child, &x, &y, &local_x, &local_y, &mask));
    assert(!(mask & Button1Mask));
}

int main(void) {
    display = XOpenDisplay(NULL);
    assert(display && DisplayWidth(display, 0) == MAX_WIDTH && DisplayHeight(display, 0) == MAX_HEIGHT);
    window = XCreateSimpleWindow(display, DefaultRootWindow(display), 80, 50, 340, 286, 2, 0, 0);
    XMapWindow(display, window);
    check(82, 52, 340, 286);
    XMoveWindow(display, window, -12, 700);
    check(0, MAX_HEIGHT - 286, 340, 286);
    XMoveResizeWindow(display, window, 1250, -20, 280, 86);
    check(MAX_WIDTH - 280, 0, 280, 86);
    XCloseDisplay(display);
    return 0;
}
