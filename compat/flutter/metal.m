// Strong import from FlutterMacOS. The pinned Metal framework lacks this
// NSError user-info key for command encoder diagnostics.
@class NSString;
NSString *const MTLCommandBufferEncoderInfoErrorKey = @"MTLCommandBufferEncoderInfoErrorKey";
