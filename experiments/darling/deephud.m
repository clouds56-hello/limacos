// Compatibility for the pinned macOS DeepHUD 1.0.0 application in Darling.
// Declare only the Objective-C ABI surface we use. No Apple SDK is needed.
extern const char *getprogname(void);
extern int strcmp(const char *, const char *);
typedef void (*IMP)(void);
typedef void *Method;
extern Class objc_getClass(const char *);
extern Class object_getClass(id);
extern Method class_getInstanceMethod(Class, SEL);
extern IMP method_setImplementation(Method, IMP);
extern signed char class_addMethod(Class, SEL, IMP, const char *);
extern id objc_getAssociatedObject(id, const void *);
extern void objc_setAssociatedObject(id, const void *, id, unsigned long);

typedef struct { double x, y, width, height; } Frame;
typedef struct { float minimum, maximum, preferred; } FrameRate;

__attribute__((objc_root_class))
@interface GuestAPI
+ (id)alloc;
+ (id)stringWithUTF8String:(const char *)value;
+ (id)valueWithBytes:(const void *)bytes objCType:(const char *)type;
+ (id)numberWithUnsignedInt:(unsigned)value;
- (unsigned)unsignedIntValue;
- (void)getValue:(void *)data;
- (void)release;
- (void)setViewsNeedDisplay:(signed char)value;
- (void)performSelector:(SEL)selector withObject:(id)object afterDelay:(double)delay;
- (long)type;
- (unsigned long)modifierFlags;
- (id)initWithSource:(id)source injectionTime:(long)at forMainFrameOnly:(signed char)main;
- (id)userContentController;
- (void)addUserScript:(id)script;
@end

// During makeKeyAndOrderFront:, AppKit can synchronously re-enter tao's
// draw callback while the event handler is locked. Keep the window order
// synchronous and defer just that paint to the next main run-loop turn.
static void (*orderWindow)(id, SEL, id);
static void (*displayWindow)(id, SEL);
static unsigned ordering;

static void order(id window, SEL command, id sender) {
    ++ordering;
    orderWindow(window, command, sender);
    --ordering;
}

static void display(GuestAPI *window, SEL command) {
    if (ordering) {
        [window setViewsNeedDisplay:1];
        [window performSelector:command withObject:0 afterDelay:0.0];
    } else {
        displayWindow(window, command);
    }
}

// This build has no input-source filtering. Remember WebKit's request so
// the matching getter round-trips it, without promising locale enforcement.
static const char localesKey;
static void setLocales(id self, SEL command, id locales) {
    (void)command;
    objc_setAssociatedObject(self, &localesKey, locales, 3); // OBJC_ASSOCIATION_COPY_NONATOMIC
}

static id inputLocales(id self, SEL command) {
    (void)command;
    return objc_getAssociatedObject(self, &localesKey);
}

// Keep the preferred frame rate as a hint. The compositor controls timing.
static const char frameRateKey;
static void setFrameRate(id self, SEL command, FrameRate rate) {
    (void)command;
    id value = [(id)objc_getClass("NSValue") valueWithBytes:&rate objCType:@encode(FrameRate)];
    objc_setAssociatedObject(self, &frameRateKey, value, 1);
}

static FrameRate frameRate(id self, SEL command) {
    (void)command;
    FrameRate rate = {0};
    [(GuestAPI *)objc_getAssociatedObject(self, &frameRateKey) getValue:&rate];
    return rate;
}

static const char reasonKey;
static void setRateReason(id self, SEL command, unsigned reason) {
    (void)command;
    id value = [(id)objc_getClass("NSNumber") numberWithUnsignedInt:reason];
    objc_setAssociatedObject(self, &reasonKey, value, 1);
}

static unsigned rateReason(id self, SEL command) {
    (void)command;
    return [(GuestAPI *)objc_getAssociatedObject(self, &reasonKey) unsignedIntValue];
}

static const char timingKey;
static void setInheritsTiming(id self, SEL command, signed char enabled) {
    (void)command;
    id value = [(id)objc_getClass("NSNumber") numberWithUnsignedInt:enabled != 0];
    objc_setAssociatedObject(self, &timingKey, value, 1);
}

static signed char inheritsTiming(id self, SEL command) {
    (void)command;
    return [(GuestAPI *)objc_getAssociatedObject(self, &timingKey) unsignedIntValue] != 0;
}

static id absent(id self, SEL command) {
    (void)self;
    (void)command;
    return 0;
}

// WebKit calls the returned release block when a resize finishes. There is
// no native resize snapshot held in this AppKit implementation.
static id resize(id self, SEL command, id reason) {
    (void)self;
    (void)command;
    (void)reason;
    return (id)^{};
}

static long menuType(id cls, SEL command, GuestAPI *event) {
    (void)cls;
    (void)command;
    long type = [event type];
    int rightClick = type == 3 || type == 4;
    int controlClick = (type == 1 || type == 2) && ([event modifierFlags] & (1UL << 18));
    return rightClick || controlClick;
}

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
    const char *name = getprogname();
    if (!name || strcmp(name, "deephud")) return;

    Class window = objc_getClass("NSWindow");
    Method front = class_getInstanceMethod(window, @selector(makeKeyAndOrderFront:));
    Method draw = class_getInstanceMethod(window, @selector(displayIfNeeded));
    Method init = class_getInstanceMethod(objc_getClass("WKWebView"), @selector(initWithFrame:configuration:));
    if (!front || !draw || !init) return;

    Class context = objc_getClass("NSTextInputContext");
    if (context && !class_getInstanceMethod(context, @selector(setAllowedInputSourceLocales:))) {
        class_addMethod(context, @selector(setAllowedInputSourceLocales:), (IMP)setLocales, "v@:@");
        class_addMethod(context, @selector(allowedInputSourceLocales), (IMP)inputLocales, "@@:");
    }
    Class menu = object_getClass((id)objc_getClass("NSMenu"));
    class_addMethod(menu, @selector(menuTypeForEvent:), (IMP)menuType, "q@:@");
    Class animation = objc_getClass("CAAnimation");
    if (animation && !class_getInstanceMethod(animation, @selector(setPreferredFrameRateRange:))) {
        class_addMethod(animation, @selector(setPreferredFrameRateRange:), (IMP)setFrameRate, "v@:{?=fff}");
        class_addMethod(animation, @selector(preferredFrameRateRange), (IMP)frameRate, "{?=fff}@:");
    }
    if (animation && !class_getInstanceMethod(animation, @selector(setHighFrameRateReason:))) {
        class_addMethod(animation, @selector(setHighFrameRateReason:), (IMP)setRateReason, "v@:I");
        class_addMethod(animation, @selector(highFrameRateReason), (IMP)rateReason, "I@:");
    }
    Class layer = objc_getClass("CALayer");
    if (layer && !class_getInstanceMethod(layer, @selector(setInheritsTiming:))) {
        class_addMethod(layer, @selector(setInheritsTiming:), (IMP)setInheritsTiming, "v@:c");
        class_addMethod(layer, @selector(inheritsTiming), (IMP)inheritsTiming, "c@:");
    }
    class_addMethod(objc_getClass("NSApplication"), @selector(_cursorRectCursor), (IMP)absent, "@@:");
    class_addMethod(window, @selector(inspectorBar), (IMP)absent, "@@:");
    class_addMethod(window, @selector(_holdResizeSnapshotWithReason:), (IMP)resize, "@?@:@");
    orderWindow = (void *)method_setImplementation(front, (IMP)order);
    displayWindow = (void *)method_setImplementation(draw, (IMP)display);
    configureView = (void *)method_setImplementation(init, (IMP)configure);
}
