#import <Foundation/Foundation.h>

NSString *DSHBridgeSocketPath(void);

// One bounded request/response over a private per-user socket. Call off the UI thread.
NSDictionary *DSHBridgeRequest(NSString *path, NSDictionary *request);

// Returns only the fields the Touch Bar renders or uses for a tap.
NSDictionary *DSHBridgeParseState(id value);
