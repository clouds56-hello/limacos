// AppKit bridge for the Rust sample. Declare just the methods used here so
// Clang can type-check message sends without an Apple SDK.
typedef struct { double x, y; } Point;
typedef struct { double x, y, width, height; } Rect;
typedef void (*IMP)(void);
extern Class objc_getClass(const char *);
extern Class objc_allocateClassPair(Class, const char *, unsigned long);
extern void objc_registerClassPair(Class);
extern signed char class_addMethod(Class, SEL, IMP, const char *);
extern id const NSFontAttributeName;
extern id const NSForegroundColorAttributeName;
extern void NSRectFill(Rect);

extern int open_book(const char *path);
extern void change_page(int step);
extern void draw_page(void);

__attribute__((objc_root_class))
@interface API
+ (id)new;
+ (id)alloc;
+ (id)mainBundle;
- (id)pathForResource:(id)name ofType:(id)type;
- (const char *)fileSystemRepresentation;
+ (id)stringWithUTF8String:(const char *)value;
+ (id)sharedApplication;
- (void)run;
- (void)terminate:(id)sender;
- (id)initWithContentRect:(Rect)frame styleMask:(unsigned long)style
                  backing:(unsigned long)backing defer:(signed char)defer;
- (void)makeKeyAndOrderFront:(id)sender;
- (void)setTitle:(id)title;
- (void)center;
- (void)setContentView:(id)view;
- (id)initWithFrame:(Rect)frame;
- (void)addSubview:(id)child;
- (void)setNeedsDisplay:(signed char)yes;
- (void)setBezelStyle:(unsigned long)style;
- (void)setTarget:(id)target;
- (void)setAction:(SEL)action;
- (void)setTag:(long)tag;
- (long)tag;
+ (id)colorWithCalibratedRed:(double)r green:(double)g blue:(double)b alpha:(double)a;
- (void)setFill;
+ (id)bezierPathWithRoundedRect:(Rect)rect xRadius:(double)rx yRadius:(double)ry;
- (void)fill;
+ (id)boldSystemFontOfSize:(double)size;
+ (id)systemFontOfSize:(double)size;
+ (id)dictionaryWithObjects:(const id *)objects forKeys:(const id *)keys count:(unsigned long)length;
- (void)drawAtPoint:(Point)position withAttributes:(id)attributes;
@end

static id string(const char *value) {
    return [(id)objc_getClass("NSString") stringWithUTF8String:value];
}

static id color(unsigned rgb) {
    return [(id)objc_getClass("NSColor") colorWithCalibratedRed:((rgb >> 16) & 255) / 255.
        green:((rgb >> 8) & 255) / 255. blue:(rgb & 255) / 255. alpha:1.];
}

// Rust uses top-left coordinates for both layout and screenshot assertions.
void rectangle(double x, double y, double w, double h, double radius, unsigned rgb) {
    Rect bounds = {x, 340 - y - h, w, h};
    [color(rgb) setFill];
    if (radius > 0) {
        [[(id)objc_getClass("NSBezierPath") bezierPathWithRoundedRect:bounds
            xRadius:radius yRadius:radius] fill];
    } else NSRectFill(bounds);
}

void text(const char *value, double x, double y, double size, int bold, unsigned rgb) {
    id font = (id)objc_getClass("NSFont");
    id keys[] = {NSFontAttributeName, NSForegroundColorAttributeName};
    id values[] = {bold ? [font boldSystemFontOfSize:size] : [font systemFontOfSize:size], color(rgb)};
    id attributes = [(id)objc_getClass("NSDictionary") dictionaryWithObjects:values forKeys:keys count:2];
    [string(value) drawAtPoint:(Point){x, 340 - y - size * 1.28} withAttributes:attributes];
}

static void draw(id view, SEL command, Rect dirty) {
    (void)view;
    (void)command;
    (void)dirty;
    draw_page();
}

static void clicked(id view, SEL command, id sender) {
    (void)command;
    int step = (int)[sender tag];
    if (step == 0) {
        [[(id)objc_getClass("NSApplication") sharedApplication] terminate:sender];
        return;
    }
    change_page(step);
    [view setNeedsDisplay:1];
}

static void button(id view, double x, const char *label, int tag) {
    id b = [[(id)objc_getClass("NSButton") alloc] initWithFrame:(Rect){x, 18, 90, 34}];
    [b setBezelStyle:1];
    [b setTitle:string(label)];
    [b setTarget:view];
    [b setAction:@selector(turnPage:)];
    [b setTag:tag];
    [view addSubview:b];
}

int run_window(void) {
    @autoreleasepool {
        id bundle = [(id)objc_getClass("NSBundle") mainBundle];
        id path = [bundle pathForResource:string("palettes") ofType:string("txt")];
        if (!open_book([path fileSystemRepresentation])) return 2;
        id app = [(id)objc_getClass("NSApplication") sharedApplication];
        Class viewClass = objc_allocateClassPair(objc_getClass("NSView"), "ColorNotesView", 0);
        if (!viewClass || !class_addMethod(viewClass, @selector(drawRect:), (IMP)draw,
                "v@:{CGRect={CGPoint=dd}{CGSize=dd}}") ||
            !class_addMethod(viewClass, @selector(turnPage:), (IMP)clicked, "v@:@")) return 3;
        objc_registerClassPair(viewClass);

        Rect bounds = {0, 0, 540, 340};
        id window = [[(id)objc_getClass("NSWindow") alloc] initWithContentRect:bounds
                      styleMask:1 backing:2 defer:0];
        id view = [[(id)viewClass alloc] initWithFrame:bounds];
#if defined(__arm64__)
        [window setTitle:string("Color Notes (arm64)")];
#else
        [window setTitle:string("Color Notes (x86_64)")];
#endif
        [window setContentView:view];
        button(view, 228, "Back", -1);
        button(view, 328, "Next", 1);
        button(view, 428, "Quit", 0);
        [window center];
        [window makeKeyAndOrderFront:0];
        [app run];
    }
    return 0;
}
