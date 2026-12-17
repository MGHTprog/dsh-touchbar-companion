#import <AppKit/AppKit.h>
#import <objc/message.h>

@interface Probe : NSObject <NSApplicationDelegate, NSTouchBarDelegate>
@end

@implementation Probe {
  NSTouchBar *_bar;
  NSRunningApplication *_target;
  NSTimer *_timer;
  NSDate *_deadline;
  BOOL _displayed;
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
  NSArray *targets = [NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.deepseek.harness"];
  NSRunningApplication *foreground = NSWorkspace.sharedWorkspace.frontmostApplication;
  for (NSRunningApplication *candidate in targets) {
    if (candidate.processIdentifier == foreground.processIdentifier) _target = candidate;
  }
  if (!_target && targets.count == 1) _target = targets.firstObject;
  if (!_target) {
    fputs("Open the DSH desktop app first. If several copies are running, bring the target one to the foreground.\n", stderr);
    exit(1);
  }
  if (![NSTouchBar respondsToSelector:NSSelectorFromString(@"presentSystemModalTouchBar:placement:systemTrayItemIdentifier:")] ||
      ![NSTouchBar respondsToSelector:NSSelectorFromString(@"dismissSystemModalTouchBar:")]) {
    fputs("macOS does not expose the required Touch Bar presentation methods.\n", stderr);
    exit(2);
  }
  fprintf(stderr, "Waiting for DSH pid=%d; switch to its window and tap ‘DSH Touch Bar test’.\n", _target.processIdentifier);
  _bar = [NSTouchBar new];
  _bar.delegate = self;
  _bar.defaultItemIdentifiers = @[@"dsh-touchbar.probe"];
  _deadline = [NSDate dateWithTimeIntervalSinceNow:90];
  _timer = [NSTimer scheduledTimerWithTimeInterval:0.2 target:self selector:@selector(tick:) userInfo:nil repeats:YES];
}

- (void)tick:(NSTimer *)timer {
  if (_deadline.timeIntervalSinceNow <= 0 || _target.terminated) {
    fputs("Timed out before a verified tap.\n", stderr);
    [self dismiss];
    exit(3);
  }
  BOOL foreground = [NSWorkspace sharedWorkspace].frontmostApplication.processIdentifier == _target.processIdentifier;
  if (!foreground) {
    [self dismiss];
  } else if (!_displayed) {
    SEL selector = NSSelectorFromString(@"presentSystemModalTouchBar:placement:systemTrayItemIdentifier:");
    ((void (*)(id, SEL, NSTouchBar *, long long, NSString *))objc_msgSend)(NSTouchBar.class, selector, _bar, 1, nil);
    _displayed = YES;
    fprintf(stderr, "Requested Touch Bar presentation while DSH pid=%d remains foreground.\n", _target.processIdentifier);
  }
}

- (void)dismiss {
  if (!_displayed) return;
  SEL selector = NSSelectorFromString(@"dismissSystemModalTouchBar:");
  ((void (*)(id, SEL, NSTouchBar *))objc_msgSend)(NSTouchBar.class, selector, _bar);
  _displayed = NO;
}

- (NSTouchBarItem *)touchBar:(NSTouchBar *)bar makeItemForIdentifier:(NSTouchBarItemIdentifier)identifier {
  NSCustomTouchBarItem *item = [[NSCustomTouchBarItem alloc] initWithIdentifier:identifier];
  item.view = [NSButton buttonWithTitle:@"DSH Touch Bar test" target:self action:@selector(tap:)];
  fputs("AppKit requested the test item.\n", stderr);
  return item;
}

- (void)tap:(id)sender {
  pid_t front = [NSWorkspace sharedWorkspace].frontmostApplication.processIdentifier;
  if (front != _target.processIdentifier) return;
  fprintf(stderr, "Tap received with DSH foreground (pid=%d).\n", front);
  [NSApp terminate:nil];
}

- (void)applicationWillTerminate:(NSNotification *)notification {
  [_timer invalidate];
  [self dismiss];
}

@end

int main(void) {
  @autoreleasepool {
    NSApplication *application = [NSApplication sharedApplication];
    [application setActivationPolicy:NSApplicationActivationPolicyAccessory];
    Probe *probe = [Probe new];
    application.delegate = probe;
    [application run];
  }
  return 0;
}
