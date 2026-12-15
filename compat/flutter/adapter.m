// Only the verified Butterfly release or an explicitly selected development
// bundle may install these methods. Development builds supply both macros.
#include "skia.h"
#if defined(BUTTERFLY)
#define FLUTTER_EXECUTABLE "butterfly"
#if defined(__arm64__)
#define SNAPSHOT_SIZE 0xbe48c0
#else
#define SNAPSHOT_SIZE 0xc4f580
#endif
#endif
extern const char *getprogname(void);
extern int strcmp(const char *, const char *);
typedef void (*IMP)(void);
typedef void *Method;
extern Class objc_getClass(const char *);
extern Method class_getInstanceMethod(Class, SEL);
extern IMP method_getImplementation(Method);
extern const char *method_getTypeEncoding(Method);
extern IMP method_setImplementation(Method, IMP);
extern signed char class_addMethod(Class, SEL, IMP, const char *);
extern id objc_getAssociatedObject(id, const void *);
extern void objc_setAssociatedObject(id, const void *, id, unsigned long);

__attribute__((objc_root_class))
@interface Guest
+ (id)new;
+ (id)stringWithUTF8String:(const char *)text;
- (const char *)UTF8String;
- (id)superview;
- (id)subviews;
- (id)objectAtIndex:(Size)index;
- (void)addSubview:(id)child;
- (void)release;
@end

static int isTarget(void) {
    const char *program = getprogname();
    return program && !strcmp(program, FLUTTER_EXECUTABLE);
}

// The exports trie has both symbols. In the pinned Darling build dlsym
// finds kDartSnapshotData but misses kDartSnapshotText. The two exports
// start at __const and __text respectively in both slices of this App image.
typedef struct { const char *file; void *base; const char *name; void *addr; } ImageInfo;
extern int dladdr(const void *, ImageInfo *);
extern void *dlsym(void *, const char *);
extern void *getsectiondata(void *, const char *, const char *, Size *);

static void *lookup(void *handle, const char *symbol) {
    void *result = dlsym(handle, symbol);
    if (result || strcmp(symbol, "kDartSnapshotText") || !isTarget()) return result;
    void *data = dlsym(handle, "kDartSnapshotData");
    ImageInfo image = {0};
    if (!data || !dladdr(data, &image) || !image.base || !image.file ||
        !strstr(image.file, "/App.framework/")) return 0;
    Size size = 0;
    if (getsectiondata(image.base, "__TEXT", "__const", &size) != data) return 0;
    void *text = getsectiondata(image.base, "__TEXT", "__text", &size);
    return size == SNAPSHOT_SIZE ? text : 0;
}

__attribute__((used, section("__DATA,__interpose,interposing")))
static const void *const dartSymbols[2] = {(const void *)lookup, (const void *)dlsym};

// The Impeller metallib needs an LLVM operation the pinned Iridium translator
// cannot handle. Flutter 3.50.3 also ships its Skia Metal renderer.
static _Bool enableImpeller(id project, SEL cmd) {
    (void)project;
    (void)cmd;
    return 0;
}

static id (*compile)(id, SEL, id, id, id *);
static id compileSkia(id device, SEL cmd, id source, id options, id *error) {
    char *rewritten = rewriteSkia([source UTF8String]);
    if (rewritten) {
        id translated = [objc_getClass("NSString") stringWithUTF8String:rewritten];
        free(rewritten);
        if (translated) source = translated;
    }
    return compile(device, cmd, source, options, error);
}

#if defined(BUTTERFLY)
// The window_manager plugin walks two parents above the close button.
// Darling provides unattached controls for this window's hidden title bar.
static id (*standardButton)(id, SEL, Size);
static char titlebarKey;
static id titleButton(id window, SEL cmd, Size index) {
    id button = standardButton(window, cmd, index);
    if (!button || [button superview]) return button;
    id outer = objc_getAssociatedObject(window, &titlebarKey);
    if (!outer) {
        outer = [objc_getClass("NSView") new];
        id bar = [objc_getClass("NSView") new];
        [outer addSubview:bar];
        objc_setAssociatedObject(window, &titlebarKey, outer, 1);
        [bar release];
        [outer release];
    }
    [[[outer subviews] objectAtIndex:0] addSubview:button];
    return button;
}
#endif

// Flutter negates the backing y coordinate. Darling already supplies the
// top-down value. Restrict this conversion to FlutterView, never NSView.
typedef struct { double x, y; } Point;
static Point (*backingPoint)(id, SEL, Point);
static Point convertPoint(id view, SEL cmd, Point p) {
    Point result = backingPoint(view, cmd, p);
    result.y = -result.y;
    return result;
}

// Add an override when the method is inherited so the base class is untouched.
static IMP override(const char *name, SEL cmd, IMP change) {
    Class cls = objc_getClass(name);
    Method method = class_getInstanceMethod(cls, cmd);
    if (!method) return 0;
    IMP previous = method_getImplementation(method);
    if (!class_addMethod(cls, cmd, change, method_getTypeEncoding(method))) {
        previous = method_setImplementation(method, change);
    }
    return previous;
}

__attribute__((constructor))
static void install(void) {
    if (!isTarget()) return;
    override("FlutterDartProject", @selector(enableImpeller), (IMP)enableImpeller);
    compile = (void *)override("MTLDeviceInternal", @selector(newLibraryWithSource:options:error:), (IMP)compileSkia);
#if defined(BUTTERFLY)
    standardButton = (void *)override("NSWindow", @selector(standardWindowButton:), (IMP)titleButton);
#endif
    backingPoint = (void *)override("FlutterView", @selector(convertPointToBacking:), (IMP)convertPoint);
}
