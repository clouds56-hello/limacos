// An SDK-free macOS program that submits real work and checks the result.
// These declarations cover only the Objective-C messages used here.
typedef unsigned long Size;
extern id MTLCreateSystemDefaultDevice(void);
extern int puts(const char *);
extern void *objc_autoreleasePoolPush(void);
extern void objc_autoreleasePoolPop(void *);

__attribute__((objc_root_class))
@interface MetalObject
- (void)release;
- (id)newCommandQueue;
- (id)newBufferWithBytes:(const void *)bytes length:(Size)length options:(Size)options;
- (id)commandBuffer;
- (id)blitCommandEncoder;
- (void)copyFromBuffer:(id)source sourceOffset:(Size)offset
              toBuffer:(id)destination destinationOffset:(Size)target size:(Size)size;
- (void)endEncoding;
- (void)commit;
- (void)waitUntilCompleted;
- (Size)status;
- (void *)contents;
@end

static int checkCopy(id device, id queue) {
    unsigned char source[4096], initial[4096];
    for (Size i = 0; i < sizeof source; ++i) {
        source[i] = (unsigned char)(57 * i + (i >> 4));
        initial[i] = source[i] ^ 255;
    }
    // MTLResourceStorageModeShared is zero. Initialize every destination
    // byte to a different value so a no-op encoder fails the test.
    id input = [device newBufferWithBytes:source length:sizeof source options:0];
    id output = [device newBufferWithBytes:initial length:sizeof initial options:0];
    id commands = [queue commandBuffer];
    id blit = [commands blitCommandEncoder];
    int result = 4;
    if (!input || !output || !blit) {
        puts("Failed to allocate Metal buffers or blit encoder");
    } else {
        [blit copyFromBuffer:input sourceOffset:0 toBuffer:output destinationOffset:0 size:sizeof source];
        [blit endEncoding];
        [commands commit];
        [commands waitUntilCompleted];
        const unsigned char *bytes = [output contents];
        if ([commands status] != 4 || !bytes) {
            puts("Metal command buffer did not complete");
            result = 5;
        } else {
            result = 0;
            for (Size i = 0; i < sizeof source; ++i) {
                if (source[i] != bytes[i]) {
                    puts("Metal buffer readback differs");
                    result = 6;
                    break;
                }
            }
        }
    }
    [input release];
    [output release];
    return result;
}

int main(void) {
    void *pool = objc_autoreleasePoolPush();
    id device = MTLCreateSystemDefaultDevice();
    id queue = [device newCommandQueue];
    int result;
    if (!device) {
        puts("No Metal device. Check the native dependencies of LLVM 21 and Mesa");
        result = 2;
    } else if (!queue) {
        puts("Cannot create a Metal command queue");
        result = 3;
    } else {
        result = checkCopy(device, queue);
    }
    [queue release];
    [device release];
    objc_autoreleasePoolPop(pool);
    if (result == 0) puts("Metal blit completed. Matched 4096 bytes.");
    return result;
}
