#import <Cocoa/Cocoa.h>
#import <CommonCrypto/CommonDigest.h>
#import <ImageIO/ImageIO.h>
#import <WebKit/WebKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <unistd.h>
#include <iostream>
#include "service.hpp"
#include "mac-data.hpp"
namespace pp = planet;
static std::unique_ptr<pp::Service> atlas;
static WKWebView* view;
static NSWindow* shell;
static bool smoke = false;
#ifdef INTERFACE_TEST
static bool saveExamples = false;
#endif
static int result = 1;
static NSString* str(const pp::Str& s) {
    return [NSString stringWithUTF8String:s.c_str()] ?: @"";
}
static bool localURL(NSURL* url) {
    return [url.scheme isEqualToString:@"atlas"] && [url.host isEqualToString:@"localhost"] && !url.port &&
           !url.user && !url.password;
}
static dispatch_queue_t dataQueue;
static NSMutableSet<id<WKURLSchemeTask>>* pending;
using Change = std::function<pp::Reply()>;
static pp::Reply desktop(NSURLRequest* request, Change& job) {
    using namespace pp;
    if (![[request valueForHTTPHeaderField:@"X-PlanetPhase"] isEqualToString:@"1"])
        return failure("无效请求", 403);
    NSString* path = request.URL.path;
    bool source = [path isEqualToString:@"/_desktop/source"];
    bool png = [path isEqualToString:@"/_desktop/png"];
    if (!source && !png && ![path isEqualToString:@"/_desktop/tags"])
        return failure("未知操作");
    NSData* bytes = request.HTTPBody;
    if (!bytes && request.HTTPBodyStream) {
        NSInputStream* input = request.HTTPBodyStream;
        auto out = [NSMutableData new];
        uint8_t buffer[16384];
        [input open];
        while (out.length <= exportLimit(png)) {
            NSInteger n = [input read:buffer maxLength:sizeof buffer];
            if (n <= 0)
                break;
            [out appendBytes:buffer length:n];
        }
        [input close];
        bytes = out;
    }
    if (!bytes.length || bytes.length > exportLimit(png))
        return failure("无法读取导出数据");
    NSString* filename;
    try {
        auto first = (const u8*)bytes.bytes;
        if (source) {
            Selection action(Bytes(first, first + bytes.length));
            if (smoke)
                return response(JSON{{"canceled", true}}.dump());
            fs::path file;
            if (!action.reset()) {
                NSOpenPanel* picker = [NSOpenPanel openPanel];
                picker.title = str(action.title());
                auto data = dataDirectory();
                std::error_code ec;
                if (fs::is_directory(data, ec))
                    picker.directoryURL = [NSURL fileURLWithFileSystemRepresentation:data.c_str()
                                                                         isDirectory:YES
                                                                       relativeToURL:nil];
                picker.allowsMultipleSelection = NO;
                picker.canChooseDirectories = NO;
                picker.allowedContentTypes = action.dem()   ? @[ UTTypeTIFF ]
                                             : action.spk() ? @[ [UTType typeWithFilenameExtension:@"bsp"] ]
                                                            : @[ UTTypeZIP ];
                if ([picker runModal] != NSModalResponseOK)
                    return response(JSON{{"canceled", true}}.dump());
                file = picker.URL.fileSystemRepresentation;
            }
            job = [action, file]() { return response(atlas->change(action, file).dump()); };
            return {};
        }
        filename =
            str(exportName(png, request.URL.query.UTF8String ?: "", Bytes(first, first + bytes.length)));
    } catch (const std::exception& e) {
        return failure(e.what());
    }
#ifdef INTERFACE_TEST
    if (saveExamples) {
        if (![bytes writeToFile:filename atomically:YES])
            return failure("测试导出失败");
        return response(JSON{{"canceled", true}}.dump());
    }
#endif
    if (smoke)
        return response("{\"canceled\":true}");
    auto panel = [NSSavePanel savePanel];
    panel.title = png ? @"导出地图 PNG" : @"导出地貌标签";
    panel.allowedContentTypes = png ? @[ UTTypePNG ] : @[ UTTypeJSON ];
    panel.nameFieldStringValue = filename;
    if ([panel runModal] != NSModalResponseOK)
        return response("{\"canceled\":true}");
    return [bytes writeToURL:panel.URL atomically:YES] ? response("{}") : failure("写入失败");
}

@interface WindowHost
    : NSObject <WKURLSchemeHandler, WKNavigationDelegate, NSApplicationDelegate, WKUIDelegate>
@end
@implementation WindowHost
- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication*)app {
    return YES;
}
- (void)webView:(WKWebView*)sender
    decidePolicyForNavigationAction:(WKNavigationAction*)action
                    decisionHandler:(void (^)(WKNavigationActionPolicy))decision {
    NSURL* url = action.request.URL;
    if (action.navigationType == WKNavigationTypeLinkActivated &&
        [url.absoluteString isEqualToString:@"https://github.com/10deg/PlanetPhase"]) {
        [[NSWorkspace sharedWorkspace] openURL:url];
    }
    decision(localURL(url) ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
- (void)webView:(WKWebView*)sender startURLSchemeTask:(id<WKURLSchemeTask>)task {
    @autoreleasepool {
        NSURLRequest* request = task.request;
        NSURL* url = request.URL;
        if (!localURL(url)) {
            [task didFailWithError:[NSError errorWithDomain:NSURLErrorDomain
                                                       code:NSURLErrorBadURL
                                                   userInfo:nil]];
            return;
        }
        pp::Str target = url.path.UTF8String ?: "/";
        if (target.empty())
            target = "/";
        if (url.query)
            target += "?" + pp::Str(url.query.UTF8String);
        [pending addObject:task];
        void (^send)(const pp::Reply&) = ^(const pp::Reply& reply) {
          if (![pending containsObject:task])
              return;
          [pending removeObject:task];
          if (smoke && reply.status >= 400)
              fprintf(stderr, "HTTP %d %.145s %.150s\n", reply.status, target.c_str(),
                      pp::stringOf(reply.data).c_str());
          NSMutableDictionary* headers = [@{
              @"Content-Type" : str(reply.mime),
              @"Access-Control-Allow-Origin" : @"*",
              @"Cache-Control" : @"no-store"
          } mutableCopy];
          if (reply.mime.rfind("text/html", 0) == 0)
              headers[@"Content-Security-Policy"] = str(pp::policy);
          auto response = [[NSHTTPURLResponse alloc] initWithURL:url
                                                      statusCode:reply.status
                                                     HTTPVersion:@"HTTP/1.1"
                                                    headerFields:headers];
          [task didReceiveResponse:response];
          if (![request.HTTPMethod isEqualToString:@"HEAD"])
              [task didReceiveData:[NSData dataWithBytes:reply.data.data() length:reply.data.size()]];
          [task didFinish];
        };
        Change job;
        if ([request.HTTPMethod isEqualToString:@"POST"]) {
            auto r = desktop(request, job);
            if (!job) {
                send(r);
                return;
            }
        } else
            job = [target] { return atlas->get(target); };
        dispatch_async(dataQueue, ^{
          @autoreleasepool {
              auto reply = std::make_shared<pp::Reply>();
              try {
                  *reply = job();
              } catch (const std::exception& e) {
                  *reply = pp::failure(e.what());
              }
              dispatch_async(dispatch_get_main_queue(), ^{
                send(*reply);
              });
          }
        });
    }
}
- (void)webView:(WKWebView*)sender stopURLSchemeTask:(id<WKURLSchemeTask>)task {
    [pending removeObject:task];
}
- (void)webView:(WKWebView*)sender
    runOpenPanelWithParameters:(WKOpenPanelParameters*)params
              initiatedByFrame:(WKFrameInfo*)frame
             completionHandler:(void (^)(NSArray<NSURL*>*))completion {
    NSOpenPanel* picker = [NSOpenPanel openPanel];
    picker.allowsMultipleSelection = NO;
    completion([picker runModal] == NSModalResponseOK ? picker.URLs : nil);
}
- (void)webView:(WKWebView*)sender
    runJavaScriptConfirmPanelWithMessage:(NSString*)m
                        initiatedByFrame:(WKFrameInfo*)frame
                       completionHandler:(void (^)(BOOL))completion {
    NSAlert* a = [NSAlert new];
    a.messageText = m;
    [a addButtonWithTitle:@"确定"];
    [a addButtonWithTitle:@"取消"];
    completion([a runModal] == NSAlertFirstButtonReturn);
}
- (void)webView:(WKWebView*)sender didFailNavigation:(WKNavigation*)navigation withError:(NSError*)error {
    NSLog(@"%@", error);
}
- (void)webView:(WKWebView*)sender
    didFailProvisionalNavigation:(WKNavigation*)navigation
                       withError:(NSError*)error {
    NSLog(@"%@", error);
}
@end

#ifdef INTERFACE_TEST
static int pipeTest() {
    pp::Str path;
    while (std::getline(std::cin, path)) {
        pp::Reply r;
        try {
            if (path[0] == '{') {
                pp::Bytes data(path.begin(), path.end());
                auto arg = pp::JSON::parse(path);
                if (arg.contains("export")) {
                    auto blob = arg.at("bytes").get<pp::Bytes>();
                    r = pp::response(pp::exportName(arg.at("export") == "png", arg.value("name", ""), blob));
                } else
                    r = pp::response(
                        atlas->change(pp::Selection(data), pp::fs::u8path(arg.value("file", ""))).dump());
            } else
                r = atlas->get(path);
        } catch (const std::exception& e) {
            r = pp::failure(e.what());
        }
        std::cout << r.status << '\t' << r.mime << '\t' << r.data.size() << '\n';
        std::cout.write((const char*)r.data.data(), r.data.size()).flush();
    }
    return 0;
}
#endif
static void finish(int code) {
    result = code;
    [NSApp stop:nil];
    [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined
                                        location:NSZeroPoint
                                   modifierFlags:0
                                       timestamp:0
                                    windowNumber:0
                                         context:nil
                                         subtype:0
                                           data1:0
                                           data2:0]
             atStart:NO];
}
static void checkFrame(int step, int retries) {
    if (!retries) {
        fprintf(stderr, "Timeout at step %d\n", step);
        finish(1);
        return;
    }
    NSArray<NSString*>* wait = @[
        @"window.PlanetMap && (document.querySelector('#moon-entry').hasAttribute('href')===!document.documentElement.hasAttribute('data-moon-preview')) && !!window.planetsDesktop && document.querySelectorAll('.phase-card:not([aria-busy]) .phase-map[href]').length>=3",
        @"window.bridgeWorks===true", @"!!document.querySelector('[data-sky-thumb=mars]')",
        @"!!document.querySelector('#sky-callout .phase-map[href]')",
        @"PlanetMap.state.planet==='mars'&&PlanetMap.state.features.length>2000&&!!PlanetMap.state.observation.report&&!!PlanetMap.state.elevation.dem",
        @"window.mapSaved===true",
        @"PlanetMap.state.projection==='mercator'&&!!PlanetMap.state.projected.canvas",
        @"PlanetMap.state.planet==='moon'&&PlanetMap.state.features.length===10612&&!!PlanetMap.state.elevation.dem",
        @"PlanetMap.state.basemap==='lunar'&&!!PlanetMap.state.source.pixels&&!PlanetMap.state.source.pending"
    ];
    NSArray<NSString*>* actions = @[
        @"Promise.all([planetsDesktop.changeSource('import-dem','mars'),planetsDesktop.saveTags(new Blob([JSON.stringify({body:'Mars',version:4,features:[],tags:[]})])),new Promise(resolve=>{const c=document.createElement('canvas');c.toBlob(png=>resolve(planetsDesktop.savePNG('map.png',png)))})]).then(items=>{window.bridgeWorks=items.every(r=>r.canceled);if(!bridgeWorks)issues.push(JSON.stringify(items))});void 0",
        @"document.querySelector('#preview-sky').click()",
        @"document.querySelector('[data-sky-thumb=mars]').click()",
        @"document.querySelector('#sky-callout .phase-map').click()",
        @"var button=document.querySelector('#export-map');button.click();var timer=setInterval(()=>{if(!button.disabled){clearInterval(timer);window.mapSaved=true;}},80);void 0",
        @"var p=document.getElementById('projection');p.value='mercator';p.dispatchEvent(new Event('change'))",
        @"document.getElementById('moon-entry').click()",
        @"var p=document.getElementById('projection');p.value='globe';p.dispatchEvent(new Event('change'))"
    ];
    [view
        evaluateJavaScript:wait[step]
         completionHandler:^(id answer, NSError* error) {
           bool ready = [answer boolValue];
           if (!ready && retries % 18 == 0)
               [view evaluateJavaScript:@"[location.href,document.title,window.issues||[],document.body?."
                                        @"innerText.slice(-180),typeof PlanetMap]"
                      completionHandler:^(id v, NSError* e) {
                        NSLog(@"step %d %@ %@", step, v, error);
                      }];
           if (ready) {
               fprintf(stderr, "WKWebView %d OK\n", step);
               if (step == (atlas->moon ? 8 : 6)) {
                   finish(0);
                   return;
               }
               [view evaluateJavaScript:actions[step] completionHandler:nil];
           }
           dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 200 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
             checkFrame(step + (ready ? 1 : 0), ready ? 95 : retries - 1);
           });
         }];
}
int main(int argc, char** argv) {
    @autoreleasepool {
        try {
            auto exe = pp::fs::canonical(argv[0]);
            if (exe.parent_path().filename() == "MacOS")
                pp::fs::current_path(exe.parent_path().parent_path().parent_path().parent_path());
            smoke = argc > 1 && !strcmp(argv[1], "--smoke-test");
#ifdef INTERFACE_TEST
            if (argc > 1 && !strcmp(argv[1], "--verify-exports"))
                saveExamples = smoke = true;
            if (argc > 1 && !strcmp(argv[1], "--pipe-test")) {
                atlas = std::make_unique<pp::Service>(pp::fs::current_path() / "test-profile");
                return pipeTest();
            }
#endif
            atlas = std::make_unique<pp::Service>(smoke ? pp::fs::path{} : pp::profileFile().parent_path());
            [NSApplication sharedApplication];
            pending = [NSMutableSet set];
            dataQueue = dispatch_queue_create("org.planetphase.data", DISPATCH_QUEUE_SERIAL);
            __attribute__((objc_precise_lifetime)) WindowHost* host = [WindowHost new];
            NSApp.delegate = host;
            auto config = [WKWebViewConfiguration new];
            [config setURLSchemeHandler:host forURLScheme:@"atlas"];
            if (smoke) {
                config.websiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
                [config.userContentController
                    addUserScript:
                        [[WKUserScript alloc]
                              initWithSource:@"window.issues=[];window.addEventListener('error',e=>issues."
                                             @"push(e.message));window.addEventListener('unhandledrejection',"
                                             @"e=>issues.push(String(e.reason)));"
                               injectionTime:WKUserScriptInjectionTimeAtDocumentStart
                            forMainFrameOnly:YES]];
            }
            auto r = NSMakeRect(0, 0, 1344, 850);
            if (!smoke) {
                auto frame = NSScreen.mainScreen.frame.size;
                auto area = NSScreen.mainScreen.visibleFrame.size;
                r.size.width = std::min(std::clamp(frame.width * .94, 640., 1920.), area.width);
                r.size.height = std::min(std::clamp(frame.height * .90, 520., 1200.), area.height - 30);
            }
            shell = [[NSWindow alloc]
                initWithContentRect:r
                          styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                                    NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable
                            backing:NSBackingStoreBuffered
                              defer:NO];
            shell.title = @"PlanetPhase · 行星地图";
            shell.releasedWhenClosed = NO;
            shell.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
            shell.contentMinSize = NSMakeSize(640, 520);
            view = [[WKWebView alloc] initWithFrame:r configuration:config];
            view.navigationDelegate = host;
            view.UIDelegate = host;
            shell.contentView = view;
            [shell makeFirstResponder:view];
            if (!smoke) {
                [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
                auto menu = [NSMenu new];
                auto appMenu = [menu addItemWithTitle:@"" action:nil keyEquivalent:@""];
                appMenu.submenu = [NSMenu new];
                [appMenu.submenu addItemWithTitle:@"退出行星地图"
                                           action:@selector(terminate:)
                                    keyEquivalent:@"q"];
                auto edit = [menu addItemWithTitle:@"编辑" action:nil keyEquivalent:@""];
                edit.submenu = [[NSMenu alloc] initWithTitle:@"编辑"];
                [edit.submenu addItemWithTitle:@"剪切" action:@selector(cut:) keyEquivalent:@"x"];
                [edit.submenu addItemWithTitle:@"拷贝" action:@selector(copy:) keyEquivalent:@"c"];
                [edit.submenu addItemWithTitle:@"粘贴" action:@selector(paste:) keyEquivalent:@"v"];
                [edit.submenu addItemWithTitle:@"全选" action:@selector(selectAll:) keyEquivalent:@"a"];
                NSApp.mainMenu = menu;
                [shell center];
                [shell makeKeyAndOrderFront:nil];
                [NSApp activateIgnoringOtherApps:YES];
                result = 0;
            } else {
                [shell setFrameOrigin:NSMakePoint(-30000, -30000)];
                [shell orderBack:nil];
                dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), dispatch_get_main_queue(), ^{
                  checkFrame(0, 95);
                });
            }
            [view
                loadRequest:[NSURLRequest
                                requestWithURL:[NSURL
                                                   URLWithString:smoke
                                                                     ? @"atlas://localhost/"
                                                                       @"preview#when=2026-12-01T08%3A00&tz=8"
                                                                     : @"atlas://localhost/preview"]]];
            [NSApp run];
            [pending removeAllObjects];
            dispatch_sync(dataQueue, ^{
                          });
            atlas.reset();
            return result;
        } catch (const std::exception& e) {
            if (!smoke && argc == 1) {
                [NSApplication sharedApplication];
                NSAlert* a = [NSAlert new];
                a.messageText = @"行星地图启动失败";
                a.informativeText = str(e.what());
                [a runModal];
            }
            fprintf(stderr, "PlanetPhase: %s\n", e.what());
            return 1;
        }
    }
}
