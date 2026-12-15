// Standalone Objective-C test image. These declarations only describe the
// selectors used by this fixture. No Apple headers or libraries are linked.
typedef struct {
    double x, y, width, height;
} Rect;
typedef void (*Action)(id, SEL, id);
extern id objc_getClass(const char *);
extern Class objc_allocateClassPair(Class, const char *, unsigned long);
extern void objc_registerClassPair(Class);
extern signed char class_addMethod(Class, SEL, Action, const char *);
extern int snprintf(char *, unsigned long, const char *, ...);
extern int puts(const char *);

__attribute__((objc_root_class))
@interface NSObject
+ (id)alloc;
+ (id)new;
@end
@interface NSString : NSObject
+ (id)stringWithUTF8String:(const char *)value;
@end
@interface NSApplication : NSObject
+ (id)sharedApplication;
- (void)run;
- (void)terminate:(id)sender;
@end
@interface NSWindow : NSObject
- (id)initWithContentRect:(Rect)frame
                styleMask:(unsigned long)style
                  backing:(unsigned long)backing
                    defer:(signed char)defer;
- (void)setTitle:(id)title;
- (id)contentView;
- (void)makeKeyAndOrderFront:(id)sender;
@end
@interface NSView : NSObject
- (void)addSubview:(id)child;
- (void)setFrame:(Rect)frame;
@end
@interface NSTextField : NSView
+ (id)labelWithString:(id)text;
- (void)setStringValue:(id)text;
- (void)setAlignment:(long)alignment;
- (void)setFont:(id)font;
@end
@interface NSFont : NSObject
+ (id)systemFontOfSize:(double)size;
@end
@interface NSButton : NSView
+ (id)buttonWithTitle:(id)text target:(id)target action:(SEL)action;
@end

static id app, value;
static int count;

static id text(const char *s) { return [objc_getClass("NSString") stringWithUTF8String:s]; }
static void display(void) {
    char digits[16];
    snprintf(digits, sizeof digits, "%02d", count);
    [value setStringValue:text(digits)];
    puts(digits);
}
static void change(id self, SEL action, id sender) {
    if (action == @selector(increase:))
        ++count;
    if (action == @selector(decrease:) && count > 0)
        --count;
    if (action == @selector(reset:))
        count = 0;
    display();
}
static void quit(id self, SEL action, id sender) { [app terminate:sender]; }
static void add(id view, id child, Rect bounds) {
    [child setFrame:bounds];
    [view addSubview:child];
}
static id label(const char *s, double size) {
    id field = [objc_getClass("NSTextField") labelWithString:text(s)];
    [field setFont:[objc_getClass("NSFont") systemFontOfSize:size]];
    [field setAlignment:2];
    return field;
}
static void button(id view, id target, SEL action, const char *title, Rect bounds) {
    id b = [objc_getClass("NSButton") buttonWithTitle:text(title) target:target action:action];
    add(view, b, bounds);
}
int main(void) {
    app = [objc_getClass("NSApplication") sharedApplication];
    Class cls = objc_allocateClassPair((Class)objc_getClass("NSObject"), "Counter", 0);
    class_addMethod(cls, @selector(increase:), change, "v@:@");
    class_addMethod(cls, @selector(decrease:), change, "v@:@");
    class_addMethod(cls, @selector(reset:), change, "v@:@");
    class_addMethod(cls, @selector(finish:), quit, "v@:@");
    objc_registerClassPair(cls);
    id target = [cls new];
    id window = [[objc_getClass("NSWindow") alloc] initWithContentRect:(Rect){0, 0, 400, 276}
                                                             styleMask:3
                                                               backing:2
                                                                 defer:0];
    [window setTitle:text("Counter")];
    id view = [window contentView];
    add(view, label("COUNTER", 13), (Rect){0, 219, 400, 26});
    value = label("00", 78);
    add(view, value, (Rect){114, 109, 172, 105});
    button(view, target, @selector(decrease:), "−", (Rect){40, 134, 50, 50});
    button(view, target, @selector(increase:), "+", (Rect){310, 134, 50, 50});
    button(view, target, @selector(reset:), "Reset", (Rect){40, 34, 151, 44});
    button(view, target, @selector(finish:), "Done", (Rect){209, 34, 151, 44});
    display();
    [window makeKeyAndOrderFront:(id)0];
    [app run];
    return 0;
}
