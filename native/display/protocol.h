// Both ends are little-endian Linux. Only the selected guest window's
// pixels travel to the host. There are no paths or command strings on this
// channel. Input coordinates and keycodes refer to the guest X server.
#pragma once
#include <stdint.h>

enum {
  FRAME_MAGIC = 0x3157524d, // MRW1
  WINDOW_CLOSED = 0x3143524d, // MRC1, header only with zero dimensions and length
  MAX_WIDTH = 1280, MAX_HEIGHT = 800,
  REQUEST = 1, MOVE, PRESS, RELEASE, KEY_DOWN, KEY_UP, RESET_INPUT,
};

typedef struct {
  uint32_t magic, width, height, bytes;
} FrameHeader;

typedef struct {
  uint32_t type, x, y, code;
} InputEvent;
