#import "bridge.h"
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

enum { DSHMaxReply = 64 * 1024, DSHRequestTimeMs = 750 };

NSString *DSHBridgeSocketPath(void) {
  // Node's os.tmpdir() on macOS uses TMPDIR, then TMP or TEMP, then /tmp.
  NSDictionary *environment = NSProcessInfo.processInfo.environment;
  for (NSString *key in @[@"TMPDIR", @"TMP", @"TEMP"]) {
    NSString *candidate = environment[key];
    if (candidate.length > 0 && [candidate hasPrefix:@"/"]) {
      return [candidate stringByAppendingPathComponent:[NSString stringWithFormat:@"dsh-touchbar-bridge-%u/bridge.sock", getuid()]];
    }
  }
  NSString *temp = NSTemporaryDirectory();
  if (temp.length == 0) temp = @"/tmp";
  return [temp stringByAppendingPathComponent:[NSString stringWithFormat:@"dsh-touchbar-bridge-%u/bridge.sock", getuid()]];
}

static BOOL isPrivatePath(NSString *path, mode_t mode) {
  struct stat entry;
  return lstat(path.fileSystemRepresentation, &entry) == 0 &&
      (entry.st_mode & S_IFMT) == mode && entry.st_uid == geteuid() &&
      (entry.st_mode & (S_IRWXG | S_IRWXO)) == 0;
}

static uint64_t uptimeMs(void) {
  return clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / (uint64_t)1000000;
}

static BOOL ready(int fd, short events, uint64_t deadline) {
  for (;;) {
    uint64_t now = uptimeMs();
    if (now >= deadline) return NO;
    struct pollfd item = { .fd = fd, .events = events };
    int result = poll(&item, 1, (int)(deadline - now));
    if (result == -1 && errno == EINTR) continue;
    return result > 0 && (item.revents & events) != 0;
  }
}

static NSDictionary *exchange(int fd, struct sockaddr_un *address, NSData *body) {
  uint64_t deadline = uptimeMs() + DSHRequestTimeMs;
  int one = 1;
  if (fcntl(fd, F_SETFL, O_NONBLOCK) < 0 || fcntl(fd, F_SETFD, FD_CLOEXEC) < 0 ||
      setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one)) != 0) return nil;
  if (connect(fd, (struct sockaddr *)address, address->sun_len) != 0) {
    if (errno != EINPROGRESS || !ready(fd, POLLOUT, deadline)) return nil;
    int error = 0;
    socklen_t length = sizeof(error);
    if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &error, &length) != 0 || error != 0) return nil;
  }
  uid_t peer;
  gid_t group;
  if (getpeereid(fd, &peer, &group) != 0 || peer != geteuid()) return nil;

  const char *bytes = body.bytes;
  size_t offset = 0;
  while (offset < body.length && ready(fd, POLLOUT, deadline)) {
    ssize_t count = send(fd, bytes + offset, body.length - offset, 0);
    if (count > 0) offset += (size_t)count;
    else if (count == 0 || (errno != EINTR && errno != EAGAIN)) return nil;
  }
  if (offset != body.length) return nil;

  NSMutableData *reply = [NSMutableData new];
  while (ready(fd, POLLIN, deadline)) {
    char chunk[4096];
    ssize_t count = recv(fd, chunk, sizeof(chunk), 0);
    if (count < 0 && (errno == EINTR || errno == EAGAIN)) continue;
    if (count <= 0) return nil;
    const char *newline = memchr(chunk, '\n', (size_t)count);
    size_t length = newline ? (size_t)(newline - chunk) : (size_t)count;
    if (reply.length + length > DSHMaxReply) return nil;
    [reply appendBytes:chunk length:length];
    if (newline) {
      if (length != (size_t)count - 1) return nil;
      id parsed = [NSJSONSerialization JSONObjectWithData:reply options:0 error:NULL];
      return [parsed isKindOfClass:NSDictionary.class] ? parsed : nil;
    }
  }
  return nil;
}

NSDictionary *DSHBridgeRequest(NSString *path, NSDictionary *request) {
  if (!isPrivatePath(path.stringByDeletingLastPathComponent, S_IFDIR) || !isPrivatePath(path, S_IFSOCK)) return nil;
  struct sockaddr_un address = { .sun_family = AF_UNIX };
  const char *bytes = path.fileSystemRepresentation;
  if (!bytes || strlcpy(address.sun_path, bytes, sizeof(address.sun_path)) >= sizeof(address.sun_path)) return nil;
  address.sun_len = SUN_LEN(&address);
  NSMutableData *body = [[NSJSONSerialization dataWithJSONObject:request options:0 error:NULL] mutableCopy];
  if (!body || body.length > 1024) return nil;
  [body appendBytes:"\n" length:1];
  int fd = socket(AF_UNIX, SOCK_STREAM, 0);
  if (fd < 0) return nil;
  NSDictionary *result = exchange(fd, &address, body);
  close(fd);
  return result;
}

static NSString *text(id value, NSUInteger maxLength) {
  return [value isKindOfClass:NSString.class] && [value length] > 0 && [value length] <= maxLength ? value : nil;
}

static BOOL isBoolean(id value) {
  return [value isKindOfClass:NSNumber.class] && CFGetTypeID((__bridge CFTypeRef)value) == CFBooleanGetTypeID();
}

static BOOL isMetric(id value) {
  if (value == NSNull.null) return YES;
  if (![value isKindOfClass:NSNumber.class] || isBoolean(value)) return NO;
  double n = [value doubleValue];
  return n >= 0 && n <= 9007199254740991.0 && n == floor(n);
}

NSDictionary *DSHBridgeParseState(id value) {
  if (![value isKindOfClass:NSDictionary.class]) return nil;
  NSDictionary *input = value;
  NSString *revision = text(input[@"revision"], 128);
  NSString *locale = text(input[@"locale"], 2);
  if (!revision || ![@[@"en", @"zh"] containsObject:locale ?: @""]) return nil;
  NSArray *tasks = input[@"tasks"], *controls = input[@"controls"];
  if (![tasks isKindOfClass:NSArray.class] || tasks.count > 100 ||
      ![controls isKindOfClass:NSArray.class] || controls.count != 3) return nil;
  NSMutableSet *ids = [NSMutableSet new];
  NSMutableArray *parsedTasks = [NSMutableArray new];
  BOOL selected = NO;
  for (NSDictionary *row in tasks) {
    if (![row isKindOfClass:NSDictionary.class]) return nil;
    NSString *taskID = text(row[@"id"], 256), *label = text(row[@"label"], 120);
    NSNumber *active = row[@"selected"];
    if (!taskID || !label || [ids containsObject:taskID] || !isBoolean(active) || (selected && active.boolValue)) return nil;
    [ids addObject:taskID];
    selected = selected || active.boolValue;
    NSMutableDictionary *task = [@{ @"id": taskID, @"label": label, @"selected": active } mutableCopy];
    id stats = row[@"stats"];
    if (stats) {
      if (![stats isKindOfClass:NSDictionary.class] || !isMetric(stats[@"startedAt"])
          || !isMetric(stats[@"turns"]) || !isMetric(stats[@"tokens"])) return nil;
      task[@"stats"] = @{ @"startedAt": stats[@"startedAt"], @"turns": stats[@"turns"], @"tokens": stats[@"tokens"] };
    }
    [parsedTasks addObject:task];
  }
  NSArray *kinds = @[@[@"model"], @[@"send", @"stop"], @[@"permission"]];
  NSMutableArray *parsedControls = [NSMutableArray new];
  for (NSUInteger index = 0; index < controls.count; index++) {
    NSDictionary *row = controls[index];
    if (![row isKindOfClass:NSDictionary.class]) return nil;
    NSString *kind = text(row[@"kind"], 12), *label = text(row[@"label"], 120);
    NSNumber *enabled = row[@"enabled"];
    if (!kind || ![kinds[index] containsObject:kind] || !label || !isBoolean(enabled)) return nil;
    NSMutableDictionary *control = [@{ @"kind": kind, @"label": label, @"enabled": enabled } mutableCopy];
    id choices = row[@"choices"];
    if (choices) {
      if (index == 1 || ![choices isKindOfClass:NSArray.class] || [choices count] > 64) return nil;
      NSMutableSet *choiceIds = [NSMutableSet new];
      NSMutableArray *parsed = [NSMutableArray new];
      BOOL hasSelection = NO;
      for (NSDictionary *choice in choices) {
        if (![choice isKindOfClass:NSDictionary.class]) return nil;
        NSString *choiceID = text(choice[@"id"], 128), *title = text(choice[@"label"], 70);
        NSNumber *chosen = choice[@"selected"], *confirm = choice[@"confirm"];
        if (!choiceID || [choiceIds containsObject:choiceID] || !title || !isBoolean(chosen) || !isBoolean(confirm)
            || (hasSelection && chosen.boolValue)) return nil;
        [choiceIds addObject:choiceID];
        hasSelection = hasSelection || chosen.boolValue;
        [parsed addObject:@{ @"id": choiceID, @"label": title, @"selected": chosen, @"confirm": confirm }];
      }
      control[@"choices"] = parsed;
    }
    [parsedControls addObject:control];
  }
  return @{ @"revision": revision, @"locale": locale, @"tasks": parsedTasks, @"controls": parsedControls };
}
