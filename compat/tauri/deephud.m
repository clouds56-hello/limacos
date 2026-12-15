// Only the pinned DeepHUD release receives these document changes.
#include "tauri.h"

#if defined(__arm64__)
#include "deephud-threads.h"

__attribute__((used, section("__DATA,__interpose,interposing")))
static const void *const threadList[2] = {(const void *)deepHudThreads, (const void *)task_threads};
#endif

// The release constructs Audio during startup even with sound turned off.
// Report unsupported playback explicitly. Keep the app's own timer, event
// handling and storage. Native checkbox painting and the decorative recovery
// glyph crash this WebKit build, so use CSS for those two visual details.
static const char scriptSource[] =
    "(()=>{"
    "if(typeof window.Audio==='undefined'){"
    "window.Audio=function(src){"
    "const a=document.createElement('audio');if(src!==undefined)a.src=src;"
    "if(typeof a.play!=='function'){"
    "a.paused=true;a.currentTime=0;a.duration=NaN;a.pause=()=>{};a.load=()=>{};"
    "a.play=()=>Promise.reject(new DOMException('Audio unavailable in Darling','NotSupportedError'));"
    "}return a}}"
    "const apply=()=>{if(!document.head)return;"
    "const style=document.createElement('style');"
    "style.textContent='"
    ".completion-card>span[aria-hidden=true]{display:none!important}"
    "input[type=checkbox]{appearance:none!important;-webkit-appearance:none!important;"
    "box-sizing:border-box;width:13px;height:13px;background:transparent;"
    "border:1px solid currentColor;border-radius:3px}"
    "input[type=checkbox]:checked{background:var(--accent);box-shadow:inset 0 0 0 2px var(--surface)}"
    "input[type=checkbox]:disabled{opacity:0.55}';"
    "document.head.appendChild(style);observer.disconnect()};"
    "const observer=new MutationObserver(apply);"
    "observer.observe(document,{subtree:true,childList:true});apply()})();";

static id (*configureView)(id, SEL, Frame, id);

static id configure(id self, SEL command, Frame frame, id configuration) {
    id source = [(id)objc_getClass("NSString") stringWithUTF8String:scriptSource];
    id script = [[(id)objc_getClass("WKUserScript") alloc]
        initWithSource:source injectionTime:0 forMainFrameOnly:1];
    [[configuration userContentController] addUserScript:script];
    [script release];
    return configureView(self, command, frame, configuration);
}

__attribute__((constructor))
static void setup(void) {
    if (!installTauri("deephud")) return;
    Method init = class_getInstanceMethod(objc_getClass("WKWebView"), @selector(initWithFrame:configuration:));
    if (init) configureView = (void *)method_setImplementation(init, (IMP)configure);
}
