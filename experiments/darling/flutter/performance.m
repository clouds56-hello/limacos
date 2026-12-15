// Flutter links this class even on the Skia path. Darling does not yet
// implement the optional scaling kernel. Explicitly reject its creation
// instead of returning an encoder that would silently discard a command.
extern int puts(const char *);

__attribute__((objc_root_class))
@interface MPSUnaryImageKernel
- (void)release;
@end
@interface MPSImageBilinearScale : MPSUnaryImageKernel
@end
@implementation MPSImageBilinearScale
- (id)initWithDevice:(id)device {
    (void)device;
    puts("MPSImageBilinearScale is unavailable");
    [self release];
    return 0;
}
@end
