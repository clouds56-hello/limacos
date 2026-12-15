#include "views.h"

extern unsigned select_item(unsigned mask, unsigned row);
extern const char *item_title(unsigned index);
extern const char *packing_status(unsigned mask);
extern char *load_route(const char *path);
extern void release_route(char *title);

enum { ink = 0x163e40, paper = 0xf6f3e9, gold = 0xffcf76, mint = 0xa3e2bf };

static id color(unsigned rgb) {
    return [UIColor colorWithRed:(rgb >> 16) / 255. green:((rgb >> 8) & 255) / 255.
        blue:(rgb & 255) / 255. alpha:1.];
}

static id string(const char *text) {
    return [NSString stringWithUTF8String:text];
}

static id label(id view, Rect frame, id text, double size, unsigned rgb) {
    id field = [[UILabel alloc] initWithFrame:frame];
    [field setFont:[UIFont boldSystemFontOfSize:size]];
    [field setTextColor:color(rgb)];
    [field setText:text];
    [view addSubview:field];
    [field release];
    return field;
}

static id button(id view, Rect frame, id text, unsigned bg, unsigned fg, id target, long tag) {
    id field = [UIButton buttonWithType:1];
    [field setFrame:frame];
    [field setBackgroundColor:color(bg)];
    [field setTitle:text forState:0];
    [field setTitleColor:color(fg) forState:0];
    [[field titleLabel] setFont:[UIFont boldSystemFontOfSize:16]];
    [field setTag:tag];
    [field addTarget:target action:@selector(pressed:) forControlEvents:1UL << 6];
    [view addSubview:field];
    return field;
}

@interface TrailDelegate : UIResponder {
    UIWindow *window;
    UILabel *progress;
    UILabel *markers[4];
    UIView *segments[4];
    UIButton *rows[4];
    unsigned selection;
}
@end

@implementation TrailDelegate
- (void)refresh {
    [progress setText:string(packing_status(selection))];
    for (unsigned i = 0; i < 4; ++i) {
        int selected = selection & (1u << i);
        [segments[i] setBackgroundColor:color(i < (unsigned)__builtin_popcount(selection) ? gold : 0x426566)];
        [markers[i] setBackgroundColor:color(selected ? ink : 0xdfe6de)];
        [markers[i] setTextColor:color(selected ? mint : ink)];
        [markers[i] setText:selected ? @"IN" : @"+"];
        [rows[i] setBackgroundColor:color(selected ? mint : 0xffffff)];
    }
}

- (void)pressed:(id)sender {
    long tag = [sender tag];
    if (tag == 5) exit(0); // End this development fixture from its Close button.
    selection = select_item(selection, (unsigned)tag);
    [self refresh];
}

- (signed char)application:(id)application didFinishLaunchingWithOptions:(id)options {
    (void)application;
    (void)options;
    id path = [[NSBundle mainBundle] pathForResource:@"route" ofType:@"txt" inDirectory:@"Assets"];
    if (!path) return 0;
    char *title = load_route([path UTF8String]);
    if (!title) return 0;
    id route = string(title);
    release_route(title);
    if (!route) return 0;

    window = [[UIWindow alloc] initWithFrame:rect(0, 0, 360, 560)];
    UIViewController *root = [UIViewController new];
    [window setRootViewController:root];
    id view = [root view];
    [root release];
    [view setBackgroundColor:color(paper)];

    UIView *header = [[UIView alloc] initWithFrame:rect(0, 0, 360, 180)];
    [header setBackgroundColor:color(ink)];
    [view addSubview:header];
    [header release];
    label(header, rect(24, 20, 310, 24), @"T R A I L   K I T", 12, gold);
    label(header, rect(22, 46, 318, 47), route, 33, paper);
    progress = label(header, rect(24, 100, 310, 26), 0, 16, mint);
    for (int i = 0; i < 4; ++i) {
        segments[i] = [[UIView alloc] initWithFrame:rect(24 + 80 * i, 144, 72, 8)];
        [header addSubview:segments[i]];
        [segments[i] release];
        double y = 202 + i * 64;
        markers[i] = label(view, rect(24, y, 52, 52), 0, 16, ink);
        [markers[i] setTextAlignment:1];
        rows[i] = button(view, rect(80, y, 256, 52), string(item_title(i)), paper, ink, self, i);
    }
    button(view, rect(24, 482, 198, 52), @"Reset list", gold, ink, self, 4);
    button(view, rect(234, 482, 102, 52), @"Close", ink, paper, self, 5);
    [self refresh];
    [window makeKeyAndVisible];
    return 1;
}
@end

int main(int argc, char **argv) {
    @autoreleasepool {
        return UIApplicationMain(argc, argv, 0, NSStringFromClass([TrailDelegate class]));
    }
}
