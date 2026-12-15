// Method declarations for this sample. Keep the 64-bit object header and
// CGRect layout consistent with the Objective-C runtime on both targets.
typedef struct { double x, y; } Point;
typedef struct { double width, height; } Size;
typedef struct { Point origin; Size size; } Rect;
static inline Rect rect(double x, double y, double width, double height) {
    return (Rect){{x, y}, {width, height}};
}

extern int UIApplicationMain(int, char **, id, id);
extern id NSStringFromClass(Class);
extern void exit(int);

__attribute__((objc_root_class))
@interface NSObject {
    Class isa;
}
+ (id)new;
+ (Class)class;
+ (id)alloc;
- (void)release;
@end
@interface NSString : NSObject
+ (id)stringWithUTF8String:(const char *)value;
+ (id)stringWithContentsOfFile:(id)file encoding:(unsigned long)encoding error:(id *)error;
@end
@interface NSBundle : NSObject
+ (id)mainBundle;
- (id)pathForResource:(id)name ofType:(id)type inDirectory:(id)directory;
@end
@interface UIResponder : NSObject
@end
@interface UIView : UIResponder
- (id)initWithFrame:(Rect)frame;
- (void)setFrame:(Rect)frame;
- (void)addSubview:(id)view;
- (void)setBackgroundColor:(id)color;
- (long)tag;
- (void)setTag:(long)tag;
@end
@interface UIWindow : UIView
- (void)makeKeyAndVisible;
- (void)setRootViewController:(id)controller;
@end
@interface UIViewController : UIResponder
- (id)view;
@end
@interface UILabel : UIView
- (void)setText:(id)text;
- (void)setTextColor:(id)color;
- (void)setFont:(id)font;
- (void)setTextAlignment:(long)alignment;
@end
@interface UIButton : UIView
+ (id)buttonWithType:(long)type;
- (void)setTitle:(id)text forState:(unsigned long)state;
- (void)setTitleColor:(id)color forState:(unsigned long)state;
- (id)titleLabel;
- (void)addTarget:(id)target action:(SEL)selector forControlEvents:(unsigned long)events;
@end
@interface UIColor : NSObject
+ (id)colorWithRed:(double)r green:(double)g blue:(double)b alpha:(double)a;
@end
@interface UIFont : NSObject
+ (id)boldSystemFontOfSize:(double)size;
@end
