// Supply the Cocoa methods needed while the two desktop UIs initialize.
__attribute__((objc_root_class))
@interface NSObject {
  Class isa;
}
+ (id)alloc;
- (id)autorelease;
- (id)retain;
- (void)release;
- (void)dealloc;
@end

#ifdef VSCODE
#ifdef TRANSLATED_EDITOR
// A software-rendered frame can last much longer than QuartzCore's 60 Hz
// timer under emulation. Give Electron a turn to process file I/O before
// the next frame when this happens. Leave all other timers alone.
@interface NSTimer : NSObject
- (_Bool)isValid;
- (double)timeInterval;
- (void)setFireDate:(id)date;
@end
@interface NSDate : NSObject
+ (id)dateWithTimeIntervalSinceNow:(double)interval;
- (double)timeIntervalSinceNow;
@end
typedef void (*FrameMethod)(id, SEL, NSTimer *);
extern Class objc_getClass(const char *);
extern void *class_getInstanceMethod(Class, SEL);
extern FrameMethod method_setImplementation(void *, FrameMethod);
extern double CACurrentMediaTime(void);
extern id objc_getAssociatedObject(id, const void *);
extern void objc_setAssociatedObject(id, const void *, id, unsigned long);

static FrameMethod renderFrame;
static const char nextFrameKey;

static void renderAndYield(id context, SEL selector, NSTimer *timer) {
  // A layer context can replace its timer after each draw. Keep the
  // deadline on that context so another window still draws independently.
  NSDate *next = objc_getAssociatedObject(context, &nextFrameKey);
  if ([next timeIntervalSinceNow] > 0) {
    [timer setFireDate:next];
    return;
  }
  [timer retain];
  double start = CACurrentMediaTime();
  renderFrame(context, selector, timer);
  double duration = CACurrentMediaTime() - start;
  if (duration > [timer timeInterval]) {
    // Give input and IPC as much time as the draw took, up to four
    // seconds so a single stalled frame can't freeze the next repaint.
    next = [NSDate dateWithTimeIntervalSinceNow:duration < 4.0 ? duration : 4.0];
    objc_setAssociatedObject(context, &nextFrameKey, next, 1 /* retain, nonatomic */);
    if ([timer isValid]) [timer setFireDate:next];
  }
  [timer release];
}

__attribute__((constructor))
static void scheduleFrames(void) {
  void *method = class_getInstanceMethod(objc_getClass("CALayerContext"), @selector(timer:));
  if (method) renderFrame = method_setImplementation(method, renderAndYield);
}
#endif

typedef struct { double x, y, width, height; } Rect;
@interface NSArray : NSObject
- (unsigned long)count;
- (id)objectAtIndex:(unsigned long)index;
@end
@interface NSSegmentedControl : NSObject
- (id)initWithFrame:(Rect)frame;
- (void)setSegmentCount:(long)count;
- (void)setLabel:(id)label forSegment:(long)index;
- (void)setTrackingMode:(long)mode;
- (void)setTarget:(id)target;
- (void)setAction:(SEL)action;
- (void)sizeToFit;
@end

// Electron constructs this control for the editor's Touch Bar even on a
// display without Touch Bar hardware. Build it from existing AppKit methods.
@implementation NSSegmentedControl (Desktop)
+ (id)segmentedControlWithLabels:(NSArray *)labels trackingMode:(long)mode target:(id)target action:(SEL)action {
  NSSegmentedControl *control = [[[self alloc] initWithFrame:(Rect){0, 0, 80, 24}] autorelease];
  long count = (long)[labels count];
  [control setSegmentCount:count];
  for (long i = 0; i < count; ++i) {
    [control setLabel:[labels objectAtIndex:i] forSegment:i];
  }
  [control setTrackingMode:mode];
  [control setTarget:target];
  [control setAction:action];
  [control sizeToFit];
  return control;
}
@end

#else
// The private desktop has no registered handler for a content type.
@interface NSWorkspace : NSObject @end
@implementation NSWorkspace (ContentTypes)
- (id)URLForApplicationToOpenContentType:(id)type {
  (void)type;
  return (id)0;
}
@end

// There is no camera or microphone in the managed desktop. The original
// AVFoundation stub aborts even for a query. Report AVAuthorizationStatusRestricted.
@interface AVCaptureDevice : NSObject @end
@implementation AVCaptureDevice (NoCaptureDevices)
+ (long)authorizationStatusForMediaType:(id)type {
  (void)type;
  return 1;
}
@end

// This AppKit stores a raw delegate pointer. Chromium releases transient
// menu delegates before the next key event. Give the existing ivar zeroing
// weak semantics so AppKit's own menu traversal sees an empty slot.
typedef void (*MenuMethod)(void);
extern Class objc_getClass(const char *);
extern void *class_getInstanceVariable(Class, const char *);
extern long ivar_getOffset(void *);
extern void *class_getInstanceMethod(Class, SEL);
extern MenuMethod method_setImplementation(void *, MenuMethod);
extern id objc_storeWeakOrNil(id *, id);
extern void objc_destroyWeak(id *);

static long delegateOffset;
static void (*disposeMenu)(id, SEL);

static id *delegateSlot(id menu) {
  return (id *)((char *)menu + delegateOffset);
}

static void setMenuDelegate(id menu, SEL selector, id delegate) {
  (void)selector;
  objc_storeWeakOrNil(delegateSlot(menu), delegate);
}

static void deallocateMenu(id menu, SEL selector) {
  objc_destroyWeak(delegateSlot(menu));
  disposeMenu(menu, selector);
}

__attribute__((constructor))
static void menuDelegates(void) {
  Class menu = objc_getClass("NSMenu");
  void *ivar = class_getInstanceVariable(menu, "_delegate");
  void *set = class_getInstanceMethod(menu, @selector(setDelegate:));
  void *dealloc = class_getInstanceMethod(menu, @selector(dealloc));
  if (!ivar || !set || !dealloc) return;
  delegateOffset = ivar_getOffset(ivar);
  disposeMenu = (void (*)(id, SEL))method_setImplementation(dealloc, (MenuMethod)deallocateMenu);
  method_setImplementation(set, (MenuMethod)setMenuDelegate);
}

// Chromium installs a Services menu filter during browser startup. The
// guest has no registered desktop services to add to the contextual menu.
#ifdef __arm64__
typedef _Bool BOOL;
#else
typedef signed char BOOL;
#endif

// Chromium parses its own URLs. AppKit also interprets process arguments
// as switch/value pairs and otherwise asks the delegate to open documents.
// That second request can keep a headless command alive after it finishes.
@interface NSApplication : NSObject @end
@implementation NSApplication (BrowserArguments)
- (BOOL)_openArgumentDocuments:(id)documents {
  (void)documents;
  return 0;
}
@end

@interface _NSServiceEntry : NSObject
@property(copy) id bundleIdentifier;
@end
@implementation _NSServiceEntry
- (void)dealloc {
  [_bundleIdentifier release];
  [super dealloc];
}
@end

@interface _NSServicesMenuUpdater : NSObject @end
@implementation _NSServicesMenuUpdater
- (void)populateMenu:(id)menu withServiceEntries:(id)entries forDisplay:(BOOL)display {
  (void)menu;
  (void)entries;
  (void)display;
}
- (void)plugMenu:(id)menu intoMenu:(id)parent {
  (void)menu;
  (void)parent;
}
@end
#endif

#if defined(__arm64__) && !defined(VSCODE)
// Darling reports macOS 26.4 but lacks the weakly imported macOS 26
// interfaces used at startup. Keep the browser on its older API paths.
typedef struct { unsigned platform, version; } PlatformVersion;
extern int _availability_version_check(unsigned long, const PlatformVersion *);

static int available(unsigned long count, const PlatformVersion *versions) {
  for (unsigned long i = 0; versions && i < count; ++i) {
    if (versions[i].platform == 1 && versions[i].version >= (26u << 16)) return 0;
  }
  return _availability_version_check(count, versions);
}

__attribute__((used, section("__DATA,__interpose,interposing")))
static const void *const apiLevel[2] = {
  (const void *)available, (const void *)_availability_version_check,
};
#endif
