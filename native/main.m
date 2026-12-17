#import <AppKit/AppKit.h>
#import <objc/message.h>
#import "bridge.h"

static SEL presentSelector;
static SEL dismissSelector;
static NSString *const TaskItem = @"com.dsh-touchbar.tasks";
static NSString *const TaskCell = @"com.dsh-touchbar.task";
static NSString *const ChoiceItem = @"com.dsh-touchbar.choices";
static NSString *const BackItem = @"com.dsh-touchbar.back";
static const NSInteger HomePage = -1;

@interface TaskView : NSScrubberItemView
@property (nonatomic, readonly) NSTextField *title;
@property (nonatomic, readonly) NSTextField *detail;
@end

@implementation TaskView
- (instancetype)initWithFrame:(NSRect)frame {
  self = [super initWithFrame:frame];
  if (!self) return nil;
  _title = [NSTextField labelWithString:@""];
  _detail = [NSTextField labelWithString:@""];
  _title.font = [NSFont systemFontOfSize:12 weight:NSFontWeightMedium];
  _detail.font = [NSFont monospacedDigitSystemFontOfSize:10 weight:NSFontWeightRegular];
  for (NSTextField *field in @[_title, _detail]) {
    field.lineBreakMode = NSLineBreakByTruncatingTail;
    field.autoresizingMask = NSViewWidthSizable;
    [self addSubview:field];
  }
  _title.frame = NSMakeRect(5, 14, MAX(0, frame.size.width - 10), 15);
  _detail.frame = NSMakeRect(5, 1, MAX(0, frame.size.width - 10), 13);
  return self;
}
@end

@interface TaskScrubber : NSScrubber
@property (nonatomic) NSInteger controlIndex;
@property (nonatomic) CGFloat preferredWidth;
@end

@implementation TaskScrubber
- (NSSize)intrinsicContentSize { return NSMakeSize(self.preferredWidth, 30); }
@end

@interface Bar : NSObject <NSTouchBarDelegate, NSScrubberDataSource, NSScrubberDelegate>
@property (nonatomic, readonly) NSDictionary *state;
@property (nonatomic, readonly) NSTouchBar *touchBar;
@property (nonatomic, readonly) NSInteger page;
- (instancetype)initWithState:(NSDictionary *)state page:(NSInteger)page
    navigate:(void (^)(Bar *, NSInteger))navigate tap:(void (^)(Bar *, NSDictionary *))tap;
- (void)updateTaskStats:(NSDictionary *)state;
@end

@implementation Bar {
  void (^_tap)(Bar *, NSDictionary *);
  void (^_navigate)(Bar *, NSInteger);
  __weak NSScrubber *_tabs;
}

- (instancetype)initWithState:(NSDictionary *)state page:(NSInteger)page
    navigate:(void (^)(Bar *, NSInteger))navigate tap:(void (^)(Bar *, NSDictionary *))tap {
  self = [super init];
  if (!self) return nil;
  _state = state;
  _page = page;
  _tap = [tap copy];
  _navigate = [navigate copy];
  _touchBar = [NSTouchBar new];
  _touchBar.delegate = self;
  if (page == HomePage) {
    _touchBar.defaultItemIdentifiers = @[TaskItem, NSTouchBarItemIdentifierFlexibleSpace, @"1", NSTouchBarItemIdentifierFlexibleSpace, @"0", @"2"];
    _touchBar.principalItemIdentifier = @"1";
  } else {
    _touchBar.defaultItemIdentifiers = @[BackItem, ChoiceItem];
  }
  return self;
}

- (NSScrubber *)scrubberWithWidth:(CGFloat)width cellWidth:(CGFloat)cellWidth tag:(NSInteger)tag {
  TaskScrubber *tabs = [[TaskScrubber alloc] initWithFrame:NSMakeRect(0, 0, width, 30)];
  NSScrubberFlowLayout *layout = [NSScrubberFlowLayout new];
  layout.itemSize = NSMakeSize(cellWidth, 30);
  layout.itemSpacing = 4;
  tabs.scrubberLayout = layout;
  tabs.controlIndex = tag;
  tabs.preferredWidth = width;
  tabs.mode = NSScrubberModeFree;
  tabs.continuous = NO;
  tabs.showsAdditionalContentIndicators = YES;
  tabs.selectionBackgroundStyle = NSScrubberSelectionStyle.roundedBackgroundStyle;
  [tabs registerClass:(tag == -1 ? TaskView.class : NSScrubberTextItemView.class) forItemIdentifier:TaskCell];
  tabs.dataSource = self;
  tabs.delegate = self;
  [tabs reloadData];
  NSArray *rows = tag == -1 ? _state[@"tasks"] : _state[@"controls"][(NSUInteger)tag][@"choices"];
  for (NSUInteger i = 0; i < rows.count; i++) {
    if ([rows[i][@"selected"] boolValue]) {
      tabs.selectedIndex = (NSInteger)i;
      [tabs scrollItemAtIndex:(NSInteger)i toAlignment:NSScrubberAlignmentNone];
      break;
    }
  }
  return tabs;
}

- (NSTouchBarItem *)touchBar:(NSTouchBar *)bar makeItemForIdentifier:(NSTouchBarItemIdentifier)identifier {
  NSCustomTouchBarItem *item = [[NSCustomTouchBarItem alloc] initWithIdentifier:identifier];
  if (_page != HomePage) {
    if ([identifier isEqualToString:BackItem]) {
      NSString *label = [_state[@"locale"] isEqualToString:@"zh"] ? @"‹ 返回" : @"‹ Back";
      item.view = [NSButton buttonWithTitle:label target:self action:@selector(back:)];
    } else if ([identifier isEqualToString:ChoiceItem]) {
      item.view = [self scrubberWithWidth:430 cellWidth:145 tag:_page];
    } else return nil;
    return item;
  }
  if ([identifier isEqualToString:TaskItem]) {
    NSArray *tasks = _state[@"tasks"];
    if (tasks.count == 0) {
      BOOL isChinese = [_state[@"locale"] isEqualToString:@"zh"];
      NSTextField *label = [NSTextField labelWithString:isChinese ? @"没有运行中的任务" : @"No running tasks"];
      label.textColor = NSColor.secondaryLabelColor;
      item.view = label;
      return item;
    }
    item.view = _tabs = [self scrubberWithWidth:310 cellWidth:149 tag:-1];
    return item;
  }

  NSArray *controls = _state[@"controls"];
  if (![@[@"0", @"1", @"2"] containsObject:identifier]) return nil;
  NSInteger index = identifier.integerValue;
  NSDictionary *control = controls[(NSUInteger)index];
  NSButton *button = [NSButton buttonWithTitle:control[@"label"] target:self action:@selector(press:)];
  button.tag = index;
  button.enabled = [control[@"enabled"] boolValue] && (control[@"choices"] == nil || [control[@"choices"] count] > 0);
  item.view = button;
  return item;
}

- (NSInteger)numberOfItemsForScrubber:(NSScrubber *)scrubber {
  return (NSInteger)[[self rowsFor:scrubber] count];
}

- (NSArray *)rowsFor:(NSScrubber *)scrubber {
  NSInteger index = ((TaskScrubber *)scrubber).controlIndex;
  return index == -1 ? _state[@"tasks"] : _state[@"controls"][(NSUInteger)index][@"choices"];
}

- (void)configureTask:(TaskView *)view row:(NSDictionary *)row {
  view.title.stringValue = [row[@"selected"] boolValue] ? [@"● " stringByAppendingString:row[@"label"]] : row[@"label"];
  NSDictionary *stats = row[@"stats"];
  NSNumber *start = stats[@"startedAt"], *turns = stats[@"turns"], *tokens = stats[@"tokens"];
  NSString *duration = @"—";
  if (start && (id)start != NSNull.null) {
    long long seconds = (long long)MAX(0, NSDate.date.timeIntervalSince1970 - start.doubleValue / 1000.0);
    duration = seconds >= 3600 ? [NSString stringWithFormat:@"%lld:%02lld:%02lld", seconds / 3600, seconds / 60 % 60, seconds % 60]
                               : [NSString stringWithFormat:@"%lld:%02lld", seconds / 60, seconds % 60];
  }
  NSString *rounds = turns && (id)turns != NSNull.null ? turns.stringValue : @"—";
  NSString *total = @"—";
  if (tokens && (id)tokens != NSNull.null) {
    double n = tokens.doubleValue;
    total = n >= 1000000 ? [NSString stringWithFormat:@"%.1fM", n / 1000000] :
        n >= 1000 ? [NSString stringWithFormat:@"%.1fk", n / 1000] : tokens.stringValue;
  }
  BOOL zh = [_state[@"locale"] isEqualToString:@"zh"];
  NSString *detail = [NSString stringWithFormat:@"%@ · %@%@ · %@ tok", duration, rounds, zh ? @"轮" : @" turns", total];
  if (![view.detail.stringValue isEqualToString:detail]) view.detail.stringValue = detail;
}

- (void)updateTaskStats:(NSDictionary *)state {
  _state = state;
  if (!_tabs) return;
  NSArray *tasks = state[@"tasks"];
  for (NSUInteger i = 0; i < tasks.count; i++) {
    TaskView *view = (TaskView *)[_tabs itemViewForItemAtIndex:(NSInteger)i];
    if (view) [self configureTask:view row:tasks[i]];
  }
}

- (NSScrubberItemView *)scrubber:(NSScrubber *)scrubber viewForItemAtIndex:(NSInteger)index {
  NSDictionary *row = [self rowsFor:scrubber][(NSUInteger)index];
  if (((TaskScrubber *)scrubber).controlIndex == -1) {
    TaskView *view = [scrubber makeItemWithIdentifier:TaskCell owner:nil];
    [self configureTask:view row:row];
    return view;
  }
  NSScrubberTextItemView *view = [scrubber makeItemWithIdentifier:TaskCell owner:nil];
  NSString *marker = [row[@"selected"] boolValue] ? @"● " : [row[@"confirm"] boolValue] ? @"⚠ " : @"";
  view.title = [marker stringByAppendingString:row[@"label"]];
  view.textField.lineBreakMode = NSLineBreakByTruncatingTail;
  return view;
}

- (void)scrubber:(NSScrubber *)scrubber didSelectItemAtIndex:(NSInteger)index {
  NSArray *rows = [self rowsFor:scrubber];
  if (index < 0 || (NSUInteger)index >= rows.count) return;
  NSDictionary *row = rows[(NSUInteger)index];
  if ([row[@"selected"] boolValue]) return;
  NSInteger controlIndex = ((TaskScrubber *)scrubber).controlIndex;
  NSString *kind = controlIndex == -1 ? @"task" : _state[@"controls"][(NSUInteger)controlIndex][@"kind"];
  _tap(self, @{ @"op": @"tap", @"revision": _state[@"revision"], @"kind": kind, @"id": row[@"id"] });
}

- (void)back:(NSButton *)sender { _navigate(self, HomePage); }

- (void)press:(NSButton *)sender {
  NSArray *controls = _state[@"controls"];
  if (sender.tag < 0 || (NSUInteger)sender.tag >= controls.count) return;
  NSDictionary *control = controls[(NSUInteger)sender.tag];
  if (![control[@"enabled"] boolValue]) return;
  if (control[@"choices"] != nil) {
    if ([control[@"choices"] count] > 0) _navigate(self, sender.tag);
    return;
  }
  _tap(self, @{ @"op": @"tap", @"revision": _state[@"revision"], @"kind": control[@"kind"] });
}

@end

@interface Companion : NSObject <NSApplicationDelegate>
@end

@implementation Companion {
  NSTimer *_timer;
  NSStatusItem *_statusItem;
  NSMenuItem *_status;
  NSMenuItem *_toggle;
  Bar *_bar;
  NSString *_socketPath;
  dispatch_queue_t _queue;
  BOOL _supported;
  BOOL _paused;
  BOOL _polling;
  BOOL _tapping;
  BOOL _chinese;
  NSUInteger _epoch;
  pid_t _target;
}

- (pid_t)frontmostDSH {
  NSRunningApplication *front = NSWorkspace.sharedWorkspace.frontmostApplication;
  return [front.bundleIdentifier isEqualToString:@"com.deepseek.harness"] ? front.processIdentifier : 0;
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
  _chinese = [NSLocale.preferredLanguages.firstObject hasPrefix:@"zh"];
  presentSelector = NSSelectorFromString(@"presentSystemModalTouchBar:placement:systemTrayItemIdentifier:");
  dismissSelector = NSSelectorFromString(@"dismissSystemModalTouchBar:");
  _supported = [NSTouchBar respondsToSelector:presentSelector] && [NSTouchBar respondsToSelector:dismissSelector];
  _socketPath = DSHBridgeSocketPath();
  _queue = dispatch_queue_create("com.dsh-touchbar.companion.socket", DISPATCH_QUEUE_SERIAL);
  _statusItem = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
  _statusItem.button.title = @"DSH TB";
  _statusItem.button.toolTip = _chinese ? @"DSH 触控栏助手" : @"DSH Touch Bar companion";
  NSMenu *menu = [NSMenu new];
  _status = [menu addItemWithTitle:@"" action:NULL keyEquivalent:@""];
  _toggle = [menu addItemWithTitle:_chinese ? @"暂停触控栏" : @"Pause Touch Bar" action:@selector(toggle:) keyEquivalent:@""];
  _toggle.target = self;
  if (!_supported) _toggle.hidden = YES;
  [menu addItem:NSMenuItem.separatorItem];
  [menu addItemWithTitle:_chinese ? @"退出" : @"Quit" action:@selector(terminate:) keyEquivalent:@"q"].target = NSApp;
  _statusItem.menu = menu;
  [NSWorkspace.sharedWorkspace.notificationCenter addObserver:self selector:@selector(activationChanged:)
      name:NSWorkspaceDidActivateApplicationNotification object:nil];
  _timer = [NSTimer scheduledTimerWithTimeInterval:0.3 target:self selector:@selector(tick:) userInfo:nil repeats:YES];
  [self tick:_timer];
}

- (void)hideBar {
  if (!_bar) return;
  NSTouchBar *touchBar = _bar.touchBar;
  _bar = nil;
  ((void (*)(id, SEL, NSTouchBar *))objc_msgSend)(NSTouchBar.class, dismissSelector, touchBar);
}

- (void)renderState:(NSDictionary *)state {
  if (!state) {
    [self hideBar];
    _status.title = _chinese ? @"等待桌面桥接插件" : @"Waiting for the desktop bridge";
    return;
  }
  _status.title = _chinese ? @"桥接已连接" : @"Bridge connected";
  if ([_bar.state[@"revision"] isEqual:state[@"revision"]] && [_bar.state[@"controls"] isEqual:state[@"controls"]]) {
    [_bar updateTaskStats:state];
    return;
  }
  [self presentState:state page:HomePage];
}

- (void)presentState:(NSDictionary *)state page:(NSInteger)page {
  [self hideBar];
  __weak Companion *weakSelf = self;
  // The OS hosts this bar out of process. Replace the visible system bar
  // rather than asking an item in it to present a nested popover.
  _bar = [[Bar alloc] initWithState:state page:page navigate:^(Bar *bar, NSInteger next) {
    [weakSelf navigateTo:next fromBar:bar];
  } tap:^(Bar *bar, NSDictionary *action) {
    [weakSelf acceptTap:action onBar:bar];
  }];
  ((void (*)(id, SEL, NSTouchBar *, long long, NSString *))objc_msgSend)(NSTouchBar.class, presentSelector, _bar.touchBar, 1, nil);
}

- (void)navigateTo:(NSInteger)page fromBar:(Bar *)bar {
  if (_bar != bar || _tapping || _paused || _target == 0 || [self frontmostDSH] != _target) return;
  [self presentState:bar.state page:page];
}

- (void)tick:(NSTimer *)timer {
  pid_t target = [self frontmostDSH];
  if (target != _target) {
    _target = target;
    _epoch++;
    [self hideBar];
  }
  if (!_supported || _paused || target == 0) {
    [self hideBar];
    _status.title = !_supported ? (_chinese ? @"此系统不支持触控栏接管" : @"Touch Bar presentation unavailable") :
        _paused ? (_chinese ? @"触控栏已暂停" : @"Touch Bar paused") :
        (_chinese ? @"等待 DeepSeek Harness 成为前台应用" : @"Waiting for DeepSeek Harness to come to the foreground");
    return;
  }
  if (_polling) return;
  _polling = YES;
  NSUInteger epoch = _epoch;
  NSString *path = _socketPath;
  dispatch_async(_queue, ^{
    NSDictionary *state = DSHBridgeParseState(DSHBridgeRequest(path, @{ @"op": @"state" })[@"state"]);
    dispatch_async(dispatch_get_main_queue(), ^{
      self->_polling = NO;
      if (epoch != self->_epoch || self->_paused || [self frontmostDSH] != target) return;
      [self renderState:state];
    });
  });
}

- (void)acceptTap:(NSDictionary *)action onBar:(Bar *)bar {
  if (_bar != bar || _tapping || _paused || _target == 0 || [self frontmostDSH] != _target) return;
  _tapping = YES;
  if (bar.page != HomePage) [self presentState:bar.state page:HomePage];
  NSString *path = _socketPath;
  dispatch_async(_queue, ^{
    DSHBridgeRequest(path, action);
    dispatch_async(dispatch_get_main_queue(), ^{ self->_tapping = NO; });
  });
}

- (void)activationChanged:(NSNotification *)notification { [self tick:_timer]; }

- (void)toggle:(id)sender {
  _paused = !_paused;
  _epoch++;
  _toggle.title = _paused ? (_chinese ? @"恢复触控栏" : @"Resume Touch Bar") :
      (_chinese ? @"暂停触控栏" : @"Pause Touch Bar");
  [self tick:_timer];
}

- (void)applicationWillTerminate:(NSNotification *)notification {
  [_timer invalidate];
  [self hideBar];
  [NSWorkspace.sharedWorkspace.notificationCenter removeObserver:self];
}

@end

static int checkPickerCallbacks(void) {
  [NSApplication sharedApplication];
  NSDictionary *other = @{ @"id": @"other", @"label": @"Other", @"selected": @NO, @"confirm": @YES };
  NSDictionary *state = @{ @"locale": @"en", @"revision": @"test", @"tasks": @[], @"controls": @[
    @{ @"kind": @"model", @"label": @"Model", @"enabled": @YES, @"choices": @[other] },
    @{ @"kind": @"send", @"label": @"Send", @"enabled": @YES },
    @{ @"kind": @"permission", @"label": @"Permissions", @"enabled": @YES, @"choices": @[other] },
  ] };
  __block NSInteger next = -2;
  __block NSDictionary *action = nil;
  void (^navigate)(Bar *, NSInteger) = ^(Bar *bar, NSInteger page) { next = page; };
  void (^tap)(Bar *, NSDictionary *) = ^(Bar *bar, NSDictionary *value) { action = value; };
  Bar *home = [[Bar alloc] initWithState:state page:HomePage navigate:navigate tap:tap];
  for (NSNumber *page in @[@0, @2]) {
    NSCustomTouchBarItem *entry = (NSCustomTouchBarItem *)[home touchBar:home.touchBar makeItemForIdentifier:page.stringValue];
    if (![entry.view isKindOfClass:NSButton.class]) return 3;
    [(NSButton *)entry.view performClick:nil];
    if (next != page.integerValue || action) return 4;
    Bar *picker = [[Bar alloc] initWithState:state page:next navigate:navigate tap:tap];
    NSCustomTouchBarItem *choices = (NSCustomTouchBarItem *)[picker touchBar:picker.touchBar makeItemForIdentifier:ChoiceItem];
    [picker scrubber:(NSScrubber *)choices.view didSelectItemAtIndex:0];
    if (![action[@"kind"] isEqual:state[@"controls"][page.unsignedIntegerValue][@"kind"]]
        || ![action[@"id"] isEqual:@"other"] || ![action[@"revision"] isEqual:@"test"]) return 5;
    action = nil;
    NSCustomTouchBarItem *back = (NSCustomTouchBarItem *)[picker touchBar:picker.touchBar makeItemForIdentifier:BackItem];
    [(NSButton *)back.view performClick:nil];
    if (next != HomePage || action) return 6;
  }
  puts("Model and permission buttons enter independent pages; Back does not submit");
  return 0;
}

int main(int argc, char **argv) {
  @autoreleasepool {
    if (argc == 2 && strcmp(argv[1], "--check-pickers") == 0) return checkPickerCallbacks();
    if (argc == 2 && strcmp(argv[1], "--check-bridge") == 0) {
      NSDictionary *reply = DSHBridgeRequest(DSHBridgeSocketPath(), @{ @"op": @"state" });
      if (!reply) { puts("Bridge unavailable"); return 1; }
      if (reply[@"state"] == NSNull.null) { puts("Bridge connected; no focused DSH view"); return 0; }
      if (!DSHBridgeParseState(reply[@"state"])) { puts("Invalid bridge response"); return 2; }
      puts("Bridge connected; valid Touch Bar state");
      return 0;
    }
    NSApplication *app = NSApplication.sharedApplication;
    [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
    Companion *companion = [Companion new];
    app.delegate = companion;
    [app run];
  }
  return 0;
}
