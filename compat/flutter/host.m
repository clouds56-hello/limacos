// Minimal AppKit embedder for the pinned Flutter release engine.
// Declare only the public methods used here. No SDK headers or nib files.
typedef struct { double x, y, width, height; } Rect;
extern Class objc_getClass(const char *);

__attribute__((objc_root_class))
@interface NSObject
+ (id)new;
+ (id)alloc;
+ (id)sharedApplication;
+ (id)stringWithUTF8String:(const char *)text;
+ (id)mainBundle;
- (id)privateFrameworksPath;
- (id)stringByAppendingPathComponent:(id)component;
+ (id)bundleWithPath:(id)path;
- (id)initWithPrecompiledDartBundle:(id)bundle;
- (id)initWithProject:(id)project;
- (id)initWithContentRect:(Rect)bounds styleMask:(unsigned long)style backing:(unsigned long)backing defer:(signed char)defer;
- (void)setDelegate:(id)delegate;
- (void)setContentViewController:(id)view;
- (id)view;
- (void)setFrame:(Rect)frame;
- (void)setTitle:(id)title;
- (void)makeKeyAndOrderFront:(id)sender;
- (void)center;
- (void)run;
@end

@interface RunnerDelegate : NSObject
@end
@implementation RunnerDelegate
- (signed char)applicationShouldTerminateAfterLastWindowClosed:(id)application {
    (void)application;
    return 1;
}
@end

static id string(const char *value) {
    return [(id)objc_getClass("NSString") stringWithUTF8String:value];
}

int main(void) {
    @autoreleasepool {
        id app = [(id)objc_getClass("NSApplication") sharedApplication];
        [app setDelegate:[RunnerDelegate new]];
        id dir = [[(id)objc_getClass("NSBundle") mainBundle] privateFrameworksPath];
        id path = [dir stringByAppendingPathComponent:string("App.framework")];
        id bundle = [(id)objc_getClass("NSBundle") bundleWithPath:path];
        if (!bundle) return 1;
        id project = [[(id)objc_getClass("FlutterDartProject") alloc] initWithPrecompiledDartBundle:bundle];
        if (!project) return 2;
        Rect frame = {0, 0, 520, 340};
        id window = [[(id)objc_getClass("NSWindow") alloc] initWithContentRect:frame styleMask:3 backing:2 defer:0];
        id controller = [[(id)objc_getClass("FlutterViewController") alloc] initWithProject:project];
        if (!window || !controller) return 3;
        [[controller view] setFrame:frame];
        [window setContentViewController:controller];
#if defined(__arm64__)
        [window setTitle:string(APP_TITLE " (arm64)")];
#else
        [window setTitle:string(APP_TITLE " (x86_64)")];
#endif
        [window center];
        [window makeKeyAndOrderFront:0];
        [app run];
    }
    return 0;
}
