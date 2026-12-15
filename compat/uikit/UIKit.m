// A small UIKit surface for local iOS device builds. The guest supplies
// its own delegate, view hierarchy and actions. AppKit owns drawing, event
// delivery and one top-level window. No iOS system binaries are loaded.
#if !defined(__arm64__)
#error This UIKit adapter only handles ARM64 iOS device builds.
#endif
typedef struct { double x, y; } Point;
typedef struct { double width, height; } Size;
typedef struct { Point origin; Size size; } Rect;
extern Class NSClassFromString(id);
extern id const NSFontAttributeName;
extern id const NSForegroundColorAttributeName;
extern void NSRectFill(Rect);

__attribute__((objc_root_class))
@interface NSObject {
    Class isa;
}
+ (id)new;
+ (id)alloc;
- (id)init;
- (id)retain;
- (id)autorelease;
- (void)release;
- (void)dealloc;
- (id)performSelector:(SEL)selector withObject:(id)object;
@end
@interface NSApplication : NSObject
+ (id)sharedApplication;
- (void)run;
@end
@interface NSView : NSObject
- (id)initWithFrame:(Rect)frame;
- (void)setFrame:(Rect)frame;
- (Rect)bounds;
- (void)setNeedsDisplay:(signed char)flag;
- (Point)convertPoint:(Point)point fromView:(id)view;
@end
@interface NSEvent : NSObject
- (Point)locationInWindow;
@end
@interface NSWindow : NSObject
- (id)initWithContentRect:(Rect)frame styleMask:(unsigned long)mask backing:(unsigned long)backing defer:(signed char)defer;
- (void)makeKeyAndOrderFront:(id)sender;
- (void)setContentView:(id)view;
- (void)setTitle:(id)title;
- (void)center;
@end
@interface NSColor : NSObject
+ (id)colorWithCalibratedRed:(double)r green:(double)g blue:(double)b alpha:(double)a;
+ (id)blackColor;
- (void)setFill;
@end
@interface NSFont : NSObject
+ (id)systemFontOfSize:(double)size;
@end
// The pinned AppKit already provides UIFont. Re-export it through UIKit
// and use its underlying NSFont in AppKit's string drawing API.
@interface UIFont : NSObject
- (id)_wrappedFont;
@end
@interface NSBundle : NSObject
+ (id)mainBundle;
- (id)objectForInfoDictionaryKey:(id)key;
@end
@interface NSDictionary : NSObject
+ (id)dictionaryWithObjects:(const id *)objects forKeys:(const id *)keys count:(unsigned long)count;
@end
@interface NSString : NSObject
- (id)stringByAppendingString:(id)string;
- (Size)sizeWithAttributes:(id)attributes;
- (void)drawAtPoint:(Point)p withAttributes:(id)attributes;
@end
@interface AppDelegate : NSObject
- (signed char)application:(id)application didFinishLaunchingWithOptions:(id)options;
@end

static void replace(id *slot, id value) {
    [value retain];
    [*slot release];
    *slot = value;
}

@interface UIResponder : NSObject
@end
@implementation UIResponder
@end

@interface UIColor : NSObject
@end
@implementation UIColor
+ (id)colorWithRed:(double)r green:(double)g blue:(double)b alpha:(double)a {
    return [NSColor colorWithCalibratedRed:r green:g blue:b alpha:a];
}
@end

// Each UIView is a real AppKit subview. Flipped coordinates place (0,0)
// in the top left and keep UIKit's top-down frame layout.
@interface UIView : NSView {
    id fill;
    long tag;
}
- (void)drawRect:(Rect)dirty;
@end
@implementation UIView
- (signed char)isFlipped { return 1; }
- (long)tag { return tag; }
- (void)setTag:(long)value { tag = value; }
- (void)setBackgroundColor:(id)color {
    replace(&fill, color);
    [self setNeedsDisplay:1];
}
- (void)drawRect:(Rect)dirty {
    (void)dirty;
    if (fill) {
        [fill setFill];
        NSRectFill([self bounds]);
    }
}
- (void)dealloc {
    [fill release];
    [super dealloc];
}
@end

@interface UILabel : UIView {
    id text, font, ink;
    long alignment;
}
- (void)setText:(id)value;
- (void)setTextColor:(id)color;
- (void)setTextAlignment:(long)value;
@end
@implementation UILabel
- (void)setText:(id)value { replace(&text, value); [self setNeedsDisplay:1]; }
- (void)setTextColor:(id)color { replace(&ink, color); [self setNeedsDisplay:1]; }
- (void)setFont:(id)value { replace(&font, value); [self setNeedsDisplay:1]; }
- (void)setTextAlignment:(long)value { alignment = value; [self setNeedsDisplay:1]; }
- (void)drawRect:(Rect)dirty {
    [super drawRect:dirty];
    if (!text) return;
    id keys[] = {NSFontAttributeName, NSForegroundColorAttributeName};
    id values[] = {[font _wrappedFont] ?: [NSFont systemFontOfSize:17], ink ?: [NSColor blackColor]};
    id attributes = [NSDictionary dictionaryWithObjects:values forKeys:keys count:2];
    Size size = [text sizeWithAttributes:attributes];
    Size bounds = [self bounds].size;
    double extra = bounds.width - size.width;
    double x = alignment == 1 ? extra / 2 : alignment == 2 ? extra : 0;
    [text drawAtPoint:(Point){x, (bounds.height - size.height) / 2} withAttributes:attributes];
}
- (void)dealloc {
    [text release];
    [font release];
    [ink release];
    [super dealloc];
}
@end

// Support one target per button and UIControlEventTouchUpInside. The host
// hit test chooses the view. No recipe coordinates enter the adapter.
@interface UIButton : UILabel {
    id target;
    SEL action;
    signed char tracking;
}
@end
@implementation UIButton
+ (id)buttonWithType:(long)type {
    if (type != 0 && type != 1) return 0;
    id button = [[[self alloc] initWithFrame:(Rect){{0, 0}, {96, 40}}] autorelease];
    [button setTextAlignment:1];
    return button;
}
- (void)setTitle:(id)title forState:(unsigned long)state { if (!state) [self setText:title]; }
- (void)setTitleColor:(id)color forState:(unsigned long)state { if (!state) [self setTextColor:color]; }
- (id)titleLabel { return self; }
- (void)addTarget:(id)sender action:(SEL)selector forControlEvents:(unsigned long)events {
    if (events == (1UL << 6)) {
        target = sender;
        action = selector;
    }
}
- (void)mouseDown:(NSEvent *)event {
    (void)event;
    tracking = 1;
}
- (void)mouseUp:(NSEvent *)event {
    if (!tracking || !target || !action) return;
    tracking = 0;
    Point p = [self convertPoint:[event locationInWindow] fromView:0];
    Size bounds = [self bounds].size;
    if (p.x >= 0 && p.y >= 0 && p.x < bounds.width && p.y < bounds.height) {
        [target performSelector:action withObject:self];
    }
}
@end

@interface UIViewController : UIResponder {
    id root;
}
- (id)view;
- (void)viewDidLoad;
@end
@implementation UIViewController
- (id)view {
    if (!root) {
        root = [[UIView alloc] initWithFrame:(Rect){{0, 0}, {0, 0}}];
        [self viewDidLoad];
    }
    return root;
}
- (void)viewDidLoad {}
- (void)dealloc {
    [root release];
    [super dealloc];
}
@end

@interface UIWindow : UIView {
    id controller;
    id window;
}
@end
@implementation UIWindow
- (void)setRootViewController:(id)value {
    replace(&controller, value);
    [[controller view] setFrame:[self bounds]];
}
- (void)makeKeyAndVisible {
    if (!window) {
        window = [[NSWindow alloc] initWithContentRect:[self bounds] styleMask:1 backing:2 defer:0];
        id name = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"CFBundleName"];
        [window setTitle:[name stringByAppendingString:@" (arm64)"]];
        [window center];
    }
    [window setContentView:[controller view]];
    [window makeKeyAndOrderFront:0];
}
- (void)dealloc {
    [window release];
    [controller release];
    [super dealloc];
}
@end

@interface UIApplication : UIResponder {
    id delegate;
}
- (signed char)launch:(id)appDelegate;
@end
static UIApplication *shared;
@implementation UIApplication
+ (id)sharedApplication { return shared; }
- (id)delegate { return delegate; }
- (signed char)launch:(id)appDelegate {
    delegate = appDelegate;
    return [delegate application:self didFinishLaunchingWithOptions:0];
}
@end

int UIApplicationMain(int argc, char **argv, id principal, id delegateName) {
    (void)argc;
    (void)argv;
    if (principal || !delegateName || shared) return 1;
    id app = [NSApplication sharedApplication];
    shared = [UIApplication new];
    id delegate = [NSClassFromString(delegateName) new];
    if (!delegate || ![shared launch:delegate]) return 2;
    [app run];
    return 0;
}
