// The bookmark is local to this installation. The folder picker is the only entry point
// that grants access; all shared files live under a dedicated child of that folder.
#import <Foundation/Foundation.h>
#import <TargetConditionals.h>
#if TARGET_OS_OSX
#import <AppKit/AppKit.h>
#else
#import <UIKit/UIKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#endif

static NSString *const bookmarkKey = @"MarginaliaDriveBookmark";
typedef void (*SelectionCallback)(void *, int);

#if !TARGET_OS_OSX
@interface MarginaliaPicker : NSObject <UIDocumentPickerDelegate>
@property(copy) void (^finish)(NSURL *);
@end
static MarginaliaPicker *currentPicker;
@implementation MarginaliaPicker
- (void)documentPicker:(UIDocumentPickerViewController *)picker didPickDocumentsAtURLs:(NSArray<NSURL *> *)urls {
    self.finish(urls.firstObject);
}
- (void)documentPickerWasCancelled:(UIDocumentPickerViewController *)picker { self.finish(nil); }
@end
#endif

void marginalia_drive_pick(void *context, SelectionCallback callback) {
    dispatch_async(dispatch_get_main_queue(), ^{
        void (^finish)(NSURL *) = ^(NSURL *url) {
#if !TARGET_OS_OSX
            currentPicker = nil;
#endif
            if (!url) { callback(context, 0); return; }
            BOOL access = [url startAccessingSecurityScopedResource];
#if TARGET_OS_OSX
            NSURLBookmarkCreationOptions options = 0; // Non-sandboxed local Mac build.
#else
            NSURLBookmarkCreationOptions options = NSURLBookmarkCreationMinimalBookmark;
            if (!access) { callback(context, -1); return; }
#endif
            NSData *data = [url bookmarkDataWithOptions:options includingResourceValuesForKeys:nil relativeToURL:nil error:nil];
            if (access) [url stopAccessingSecurityScopedResource];
            if (data) [[NSUserDefaults standardUserDefaults] setObject:data forKey:bookmarkKey];
            callback(context, data ? 1 : -1);
        };
#if TARGET_OS_OSX
        NSOpenPanel *panel = [NSOpenPanel openPanel];
        panel.title = @"Choose a shared folder in iCloud Drive";
        panel.canChooseFiles = NO;
        panel.canChooseDirectories = YES;
        panel.canCreateDirectories = YES;
        [panel beginWithCompletionHandler:^(NSModalResponse result) {
            finish(result == NSModalResponseOK ? panel.URL : nil);
        }];
#else
        if (currentPicker) { callback(context, -1); return; }
        UIViewController *presenter = nil;
        for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
            if (![scene isKindOfClass:UIWindowScene.class] || scene.activationState != UISceneActivationStateForegroundActive) continue;
            for (UIWindow *window in ((UIWindowScene *)scene).windows) {
                if (window.isKeyWindow) presenter = window.rootViewController;
            }
        }
        while (presenter.presentedViewController) presenter = presenter.presentedViewController;
        if (!presenter) { callback(context, -1); return; }
        UIDocumentPickerViewController *picker = [[UIDocumentPickerViewController alloc] initForOpeningContentTypes:@[UTTypeFolder] asCopy:NO];
        currentPicker = [MarginaliaPicker new];
        currentPicker.finish = finish;
        picker.delegate = currentPicker;
        [presenter presentViewController:picker animated:YES completion:nil];
#endif
    });
}

bool marginalia_drive_enabled(void) {
    return [[NSUserDefaults standardUserDefaults] dataForKey:bookmarkKey] != nil;
}
void marginalia_drive_off(void) { [[NSUserDefaults standardUserDefaults] removeObjectForKey:bookmarkKey]; }

// Operations and the single-component names are supplied only by the Rust sync engine.
// 0 lists snapshot names, 1 reads a cloud file, 2 replaces a snapshot, 3 adds an immutable asset.
char *marginalia_drive_io(int op, const char *name, const char *local) {
    @autoreleasepool {
        NSFileManager *fm = NSFileManager.defaultManager;
        NSData *bookmark = [[NSUserDefaults standardUserDefaults] dataForKey:bookmarkKey];
        NSError *error = nil;
        BOOL stale = NO;
        NSURL *folder = bookmark ? [NSURL URLByResolvingBookmarkData:bookmark options:NSURLBookmarkResolutionWithoutUI relativeToURL:nil bookmarkDataIsStale:&stale error:&error] : nil;
        if (!folder || stale) return strdup("Choose the shared iCloud Drive folder again.");
        BOOL access = [folder startAccessingSecurityScopedResource];
#if !TARGET_OS_OSX
        if (!access) return strdup("Access expired. Choose the shared iCloud Drive folder again.");
#endif
        @try {
            NSURL *root = [folder URLByAppendingPathComponent:@"Scholiloquy" isDirectory:YES];
            NSNumber *rootLink = nil;
            [root getResourceValue:&rootLink forKey:NSURLIsSymbolicLinkKey error:nil];
            if (rootLink.boolValue) return strdup("Choose a sync folder without a symbolic link.");
            if (![fm createDirectoryAtURL:root withIntermediateDirectories:YES attributes:nil error:&error]) return strdup(error.localizedDescription.UTF8String);
            NSURL *cloud = op == 0 ? root : [root URLByAppendingPathComponent:@(name)];
            NSURL *stage = [NSURL fileURLWithPath:@(local)];
            NSNumber *link = nil;
            [cloud getResourceValue:&link forKey:NSURLIsSymbolicLinkKey error:nil];
            if (link.boolValue) return strdup("Unexpected symbolic link in the sync folder.");
            if (op == 1) {
                NSString *status = nil;
                [cloud getResourceValue:&status forKey:NSURLUbiquitousItemDownloadingStatusKey error:nil];
                if ([status isEqual:NSURLUbiquitousItemDownloadingStatusNotDownloaded] ||
                    [status isEqual:NSURLUbiquitousItemDownloadingStatusDownloaded]) {
                    [fm startDownloadingUbiquitousItemAtURL:cloud error:nil];
                    return strdup("Waiting for iCloud Drive to download the latest files. Sync will retry.");
                }
            }
            __block NSError *io = nil;
            NSFileCoordinator *coord = [[NSFileCoordinator alloc] initWithFilePresenter:nil];
            if (op <= 1) {
                [coord coordinateReadingItemAtURL:cloud options:0 error:&error byAccessor:^(NSURL *url) {
                    if (op == 1) { [fm copyItemAtURL:url toURL:stage error:&io]; return; }
                    NSArray *entries = [fm contentsOfDirectoryAtPath:url.path error:&io];
                    if (!entries) return;
                    NSMutableArray *names = [NSMutableArray array];
                    for (NSString *entry in entries) {
                        NSString *actual = entry;
                        if ([entry hasPrefix:@"."] && [entry hasSuffix:@".icloud"] && entry.length > 8)
                            actual = [entry substringWithRange:NSMakeRange(1,entry.length-8)];
                        if ([actual hasPrefix:@"device-"] && [actual hasSuffix:@".json"]) [names addObject:actual];
                    }
                    NSData *data = [NSJSONSerialization dataWithJSONObject:names options:0 error:&io];
                    if (data) [data writeToURL:stage options:NSDataWritingAtomic error:&io];
                }];
            } else {
                [coord coordinateWritingItemAtURL:cloud options:NSFileCoordinatorWritingForReplacing error:&error byAccessor:^(NSURL *url) {
                    if (op == 3 && [fm fileExistsAtPath:url.path]) return;
                    NSURL *tmp = [root URLByAppendingPathComponent:[@".pending-" stringByAppendingString:NSUUID.UUID.UUIDString]];
                    if (![fm copyItemAtURL:stage toURL:tmp error:&io]) return;
                    if ([fm fileExistsAtPath:url.path]) [fm replaceItemAtURL:url withItemAtURL:tmp backupItemName:nil options:0 resultingItemURL:nil error:&io];
                    else [fm moveItemAtURL:tmp toURL:url error:&io];
                    if (io) [fm removeItemAtURL:tmp error:nil];
                }];
            }
            NSError *problem = error ?: io;
            return problem ? strdup(problem.localizedDescription.UTF8String) : NULL;
        } @finally {
            if (access) [folder stopAccessingSecurityScopedResource];
        }
    }
}
