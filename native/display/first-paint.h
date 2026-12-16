// The pinned browser and editor both open with a toolbar. During startup
// Xvfb can return a partly cleared window, or different padding bytes for
// identical 24-bit pixels. Neither is a useful first frame for the user.
#pragma once
#include "protocol.h"
#include <cstring>

inline bool hasWindowControls(const FrameHeader &frame, const char *data) {
  // Text and icons give several rows horizontal detail. A blank surface,
  // a border and the divisions between empty panes do not.
  unsigned detailedRows = 0;
  for (uint32_t y = 0; y < frame.height; ++y) {
    const auto *row = data + 4 * y * frame.width;
    unsigned changes = 0;
    for (uint32_t x = 1; x < frame.width; ++x) {
      if (std::memcmp(row + 4 * (x - 1), row + 4 * x, 3) == 0) continue;
      if (++changes == 16) {
        if (++detailedRows == 8) return true;
        break;
      }
    }
  }
  return false;
}
