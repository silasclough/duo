// Shows and controls one running iOS simulator. Usage: simulator <Xcode developer folder> <device id>
// Reads one JSON object per line on stdin; writes messages to stdout, each a 4-byte length (big-endian),
// one byte for the kind ('J' JSON answer, 'F' JPEG frame) and the contents.
// Apple has no public interface for this, so it loads the frameworks Xcode's own simulator window uses.
#import <AppKit/AppKit.h>
#import <CoreImage/CoreImage.h>
#import <IOSurface/IOSurface.h>
#import <dlfcn.h>
#import <objc/message.h>

typedef void *(*MouseFn)(CGPoint *, CGPoint *, uint32_t, uint64_t, uint64_t, double, double);
typedef void *(*KeyFn)(uint32_t, uint32_t);
typedef void *(*ButtonFn)(uint32_t, uint32_t, uint32_t);
static MouseFn mouse; static KeyFn keyFn; static ButtonFn pressFn; static id client; static id device; static dispatch_queue_t out;
static BOOL watching; static double frameWidth = 700;

static void put(char kind, NSData *d) {
  dispatch_sync(out, ^{ uint32_t n = htonl((uint32_t)d.length + 1); if (fwrite(&n, 4, 1, stdout) != 1) exit(0); fputc(kind, stdout); fwrite(d.bytes, 1, d.length, stdout); fflush(stdout); });
}
static void say(NSDictionary *o) { put('J', [NSJSONSerialization dataWithJSONObject:o options:0 error:nil]); }
static void die(NSString *why) { say(@{ @"fatal": why }); exit(1); }

static BOOL sendMessage(void *m) {
  if (!m) return NO;
  ((void (*)(id, SEL, void *, BOOL, id, id))objc_msgSend)(client, sel_registerName("sendWithMessage:freeWhenDone:completionQueue:completion:"), m, YES, nil, nil);
  return YES;
}
// Touches use fractions of the screen, from the top left. 1 down, 6 moving, 2 up.
static void touch(double x, double y, uint64_t type) {
  CGPoint p = CGPointMake(MIN(MAX(x, 0), 1), MIN(MAX(y, 0), 1));
  // Moves that come too fast are refused; the next one makes up for it, but down and up must arrive.
  for (int i = 0; i < 10 && !sendMessage(mouse(&p, NULL, 0x32, type, 0, 1, 1)) && type != 6; i++) usleep(10000);
}
static void stroke(uint32_t code, BOOL shift, BOOL cmd) {
  if (shift) sendMessage(keyFn(225, 1)); if (cmd) sendMessage(keyFn(227, 1));
  sendMessage(keyFn(code, 1)); usleep(6000); sendMessage(keyFn(code, 2));
  if (cmd) sendMessage(keyFn(227, 2)); if (shift) sendMessage(keyFn(225, 2)); usleep(9000);
}
// The key for a character on a US keyboard, as its USB code; 0 when there is none.
static uint32_t codeOf(unichar c, BOOL *shift) {
  static const char plain[] = "abcdefghijklmnopqrstuvwxyz1234567890\n\e\b\t -=[]\\\0;'`,./", upper[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZ!@#$%^&*()\0\0\0\0\0_+{}|\0:\"~<>?";
  if (!c) return 0;
  for (uint32_t i = 0; i < sizeof plain - 1; i++) { if ((unsigned char)plain[i] == c) { *shift = NO; return i + 4; } if ((unsigned char)upper[i] == c) { *shift = YES; return i + 4; } }
  return 0;
}
static BOOL writeText(NSString *t) {
  BOOL up = NO; for (NSUInteger i = 0; i < t.length; i++) if (!codeOf([t characterAtIndex:i], &up)) return NO;
  for (NSUInteger i = 0; i < t.length; i++) { uint32_t c = codeOf([t characterAtIndex:i], &up); stroke(c, up, NO); }
  return YES;
}

static id screenPort(void) {
  id io = ((id(*)(id, SEL))objc_msgSend)(device, sel_registerName("io")); id best = nil; size_t most = 0;
  for (id port in ((NSArray *(*)(id, SEL))objc_msgSend)(io, sel_registerName("ioPorts"))) {
    if (![port respondsToSelector:sel_registerName("descriptor")]) continue;
    id d = ((id(*)(id, SEL))objc_msgSend)(port, sel_registerName("descriptor")); if (![d respondsToSelector:sel_registerName("framebufferSurface")]) continue;
    IOSurfaceRef s = (__bridge IOSurfaceRef)((id(*)(id, SEL))objc_msgSend)(d, sel_registerName("framebufferSurface")); if (!s) continue;
    size_t n = IOSurfaceGetWidth(s) * IOSurfaceGetHeight(s); if (n > most) { most = n; best = d; }
  }
  return best;
}
static NSData *picture(double width, double quality, uint32_t *seen, NSMutableDictionary *size) {
  static CIContext *ctx; static CGColorSpaceRef rgb; static id port; if (!ctx) { ctx = [CIContext context]; rgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB); }
  @synchronized(device) {
    if (!port) port = screenPort(); if (!port) return nil;
    IOSurfaceRef s = (__bridge IOSurfaceRef)((id(*)(id, SEL))objc_msgSend)(port, sel_registerName("framebufferSurface")); if (!s) { port = nil; return nil; }
    uint32_t now = IOSurfaceGetSeed(s) ^ (IOSurfaceGetID(s) << 20); if (seen && *seen == now) return nil; if (seen) *seen = now;
    CIImage *i = [CIImage imageWithIOSurface:s]; double k = MIN(1, width / i.extent.size.width);
    if (size) { size[@"width"] = @(round(i.extent.size.width * k)); size[@"height"] = @(round(i.extent.size.height * k)); }
    if (k < 1) i = [i imageByApplyingTransform:CGAffineTransformMakeScale(k, k) highQualityDownsample:YES];
    return [ctx JPEGRepresentationOfImage:i colorSpace:rgb options:@{ (__bridge id)kCGImageDestinationLossyCompressionQuality: @(quality) }];
  }
}

static void handle(NSDictionary *m) {
  NSString *what = m[@"do"]; double x = [m[@"x"] doubleValue], y = [m[@"y"] doubleValue]; NSMutableDictionary *r = [@{ @"id": m[@"id"] ?: @0 } mutableCopy];
  if ([what isEqual:@"tap"]) { touch(x, y, 1); usleep((useconds_t)(MIN(MAX([m[@"hold"] doubleValue], 0.06), 5) * 1e6)); touch(x, y, 2); }
  else if ([what isEqual:@"down"]) touch(x, y, 1); else if ([what isEqual:@"move"]) touch(x, y, 6); else if ([what isEqual:@"up"]) touch(x, y, 2);
  else if ([what isEqual:@"swipe"]) {
    double x2 = [m[@"x2"] doubleValue], y2 = [m[@"y2"] doubleValue]; touch(x, y, 1); int n = 20;
    for (int i = 1; i <= n; i++) { usleep(18000); touch(x + (x2 - x) * i / n, y + (y2 - y) * i / n, 6); }
    usleep(60000); touch(x2, y2, 2);
  } else if ([what isEqual:@"type"]) { if (!writeText(m[@"text"])) r[@"paste"] = @YES; }
  else if ([what isEqual:@"key"]) stroke([m[@"code"] unsignedIntValue], [m[@"shift"] boolValue], [m[@"cmd"] boolValue]);
  else if ([what isEqual:@"button"]) { uint32_t b = [m[@"code"] unsignedIntValue]; sendMessage(pressFn(b, 1, 0x33)); usleep(80000); sendMessage(pressFn(b, 2, 0x33)); }
  else if ([what isEqual:@"watch"]) { frameWidth = MIN(MAX([m[@"width"] doubleValue], 200), 1600); watching = [m[@"on"] boolValue]; }
  else if ([what isEqual:@"shot"]) { NSData *d = picture([m[@"width"] doubleValue], 0.8, NULL, r); if (d) r[@"data"] = [d base64EncodedStringWithOptions:0]; else r[@"error"] = @"The simulator’s screen is not ready yet."; }
  else r[@"error"] = @"Unknown request.";
  say(r);
}

int main(int argc, char **argv) { @autoreleasepool {
  if (argc < 3) return 2; signal(SIGPIPE, SIG_DFL); out = dispatch_queue_create("out", NULL);
  NSString *dev = @(argv[1]); NSString *shared = [[dev stringByDeletingLastPathComponent] stringByAppendingPathComponent:@"SharedFrameworks/SimulatorKit.framework/SimulatorKit"];
  if (!dlopen("/Library/Developer/PrivateFrameworks/CoreSimulator.framework/CoreSimulator", RTLD_NOW)) die(@"Xcode’s simulator parts are missing.");
  void *kit = dlopen(shared.UTF8String, RTLD_NOW); if (!kit) kit = dlopen([dev stringByAppendingPathComponent:@"Library/PrivateFrameworks/SimulatorKit.framework/SimulatorKit"].UTF8String, RTLD_NOW); if (!kit) die(@"This Xcode’s simulator parts could not be loaded.");
  mouse = dlsym(kit, "IndigoHIDMessageForMouseNSEvent"); keyFn = dlsym(kit, "IndigoHIDMessageForKeyboardArbitrary"); pressFn = dlsym(kit, "IndigoHIDMessageForButton");
  Class c = NSClassFromString(@"_TtC12SimulatorKit24SimDeviceLegacyHIDClient"); if (!mouse || !keyFn || !pressFn || !c) die(@"Duo does not know how to control this version of the simulator.");
  NSError *e = nil; id ctx = ((id(*)(id, SEL, id, NSError **))objc_msgSend)(NSClassFromString(@"SimServiceContext"), sel_registerName("sharedServiceContextForDeveloperDir:error:"), dev, &e);
  id set = ((id(*)(id, SEL, NSError **))objc_msgSend)(ctx, sel_registerName("defaultDeviceSetWithError:"), &e);
  for (id d in [set valueForKey:@"devices"]) if ([[[d valueForKey:@"UDID"] UUIDString] isEqual:@(argv[2])]) device = d;
  if (!device) die(@"That simulator no longer exists.");
  client = ((id(*)(id, SEL, id, NSError **))objc_msgSend)([c alloc], sel_registerName("initWithDevice:error:"), device, &e); if (!client) die(e.localizedDescription ?: @"The simulator did not accept a connection.");
  say(@{ @"ready": @YES });
  dispatch_async(dispatch_queue_create("frames", NULL), ^{ uint32_t seen = 0; BOOL was = NO; double w = 0; for (;;) { @autoreleasepool { if (watching) { if (!was || w != frameWidth) seen = 0; w = frameWidth; NSData *d = picture(frameWidth, 0.7, &seen, nil); if (d) put('F', d); } was = watching; usleep(watching ? 40000 : 150000); } } });
  dispatch_async(dispatch_queue_create("in", NULL), ^{ char *line = NULL; size_t cap = 0; ssize_t n; while ((n = getline(&line, &cap, stdin)) > 0) @autoreleasepool { NSDictionary *m = [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:line length:n] options:0 error:nil]; if ([m isKindOfClass:NSDictionary.class]) handle(m); } exit(0); });
  dispatch_main();
} }
