// Private adapters for the two pinned Chromium-based applications.
// Link each framework separately to preserve dyld's two-level namespace.
__attribute__((objc_root_class))
@interface NSObject {
  Class isa;
}
+ (id)alloc;
- (id)init;
- (id)autorelease;
- (void)release;
- (void)dealloc;
@end

// The desktop has no system-wide blinking preference service. Chromium
// still registers for this weakly imported notification at startup.
#ifdef BUILD_Accessibility
const id AXPrefersNonBlinkingTextInsertionIndicatorDidChangeNotification =
  @"AXPrefersNonBlinkingTextInsertionIndicatorDidChangeNotification";

_Bool AXPrefersNonBlinkingTextInsertionIndicator(void) {
  return 0;
}

@interface AXCustomContent : NSObject
@property(copy) id label;
@property(copy) id value;
@property unsigned long importance;
@end

@implementation AXCustomContent
+ (id)customContentWithLabel:(id)label value:(id)value {
  AXCustomContent *content = [[[self alloc] init] autorelease];
  content.label = label;
  content.value = value;
  return content;
}
- (void)dealloc {
  [_label release];
  [_value release];
  [super dealloc];
}
@end
#endif

#ifdef BUILD_CoreServices
// Darling supports file events, but cannot filter the stream at source.
// Report failure so clients can still apply exclusions in their callbacks.
unsigned char FSEventStreamSetExclusionPaths(void *stream, const void *paths) {
  (void)stream;
  (void)paths;
  return 0;
}
#endif

#ifdef BUILD_CoreText
// Cocotron aborts in its internal entry point. Use the public font query.
extern const void *CTFontCopyVariationAxes(const void *font);
const void *CTFontCopyVariationAxesInternal(const void *font) {
  return CTFontCopyVariationAxes(font);
}
#endif

#ifdef BUILD_CoreVideo
extern const void *CVBufferGetAttachment(void *, const void *, unsigned *);
unsigned char CVBufferHasAttachment(void *buffer, const void *key) {
  return CVBufferGetAttachment(buffer, key, (void *)0) != (void *)0;
}
void *CVPixelFormatDescriptionCreateWithPixelFormatType(void *allocator, unsigned type) {
  (void)allocator;
  (void)type;
  return (void *)0;
}
#endif

#ifdef BUILD_LocalAuthenticationEmbeddedUI
// No system authentication UI exists in the guest. Leave the view unavailable.
@interface NSView : NSObject @end
@interface LAAuthenticationView : NSView @end
@implementation LAAuthenticationView
+ (id)alloc {
  return (id)0;
}
@end
#endif

#ifdef BUILD_AuthenticationServices
const id ASAuthorizationErrorDomain = @"com.apple.AuthenticationServices.AuthorizationError";
const id ASAuthorizationPublicKeyCredentialAttestationKindNone = @"none";
const id ASAuthorizationPublicKeyCredentialUserVerificationPreferenceDiscouraged = @"discouraged";
const id ASAuthorizationPublicKeyCredentialUserVerificationPreferencePreferred = @"preferred";
const id ASAuthorizationPublicKeyCredentialUserVerificationPreferenceRequired = @"required";
#endif

#ifdef BUILD_MediaPlayer
const id MPNowPlayingInfoPropertyCurrentPlaybackDate = @"MPNowPlayingInfoPropertyCurrentPlaybackDate";
#endif

#ifdef BUILD_UserNotifications
const id UNErrorDomain = @"UNErrorDomain";
#endif

#ifdef BUILD_VideoToolbox
const id kVTCompressionPropertyKey_PixelTransferProperties = @"PixelTransferProperties";
const id kVTHDRMetadataInsertionMode_Auto = @"Auto";
const id kVTVideoEncoderList_EncoderID = @"EncoderID";
const id kVTVideoEncoderSpecification_EncoderID = @"EncoderID";
#endif

#ifdef BUILD_CoreMIDI
// MIDI 2.0 devices are unavailable. Do not report successful I/O.
void *MIDIEventListInit(void *list, int protocol) {
  unsigned *header = list;
  if (!list) return (void *)0;
  header[0] = protocol;
  header[1] = 0;
  return header + 2;
}
void *MIDIEventListAdd(void *list, unsigned long size, void *packet, unsigned long long when,
                       unsigned long count, const unsigned *words) {
  (void)list;
  (void)size;
  (void)packet;
  (void)when;
  (void)count;
  (void)words;
  return (void *)0;
}
int MIDIInputPortCreateWithProtocol(unsigned client, const void *name, int protocol, unsigned *port, void *block) {
  (void)client;
  (void)name;
  (void)protocol;
  (void)block;
  if (port) *port = 0;
  return -4; // unimpErr
}
int MIDISendEventList(unsigned port, unsigned dest, const void *events) {
  (void)port;
  (void)dest;
  (void)events;
  return -4;
}
#endif

#ifdef BUILD_CoreGraphics
// X11 provides the event queue. There is no separate WindowServer event port.
unsigned CGSGetEventPort(int connection) {
  (void)connection;
  return 0;
}
void *CGEventCreateNextEvent(int connection) {
  (void)connection;
  return (void *)0;
}
#endif
