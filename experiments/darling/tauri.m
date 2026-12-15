#include "tauri.h"

// Match the executable from the verified application metadata.
__attribute__((constructor))
static void setup(void) {
    installTauri(TAURI_EXECUTABLE);
}
