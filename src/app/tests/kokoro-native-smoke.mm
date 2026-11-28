#import <UIKit/UIKit.h>
#import <Foundation/Foundation.h>
#import <AVFoundation/AVFoundation.h>
#include "KokoroCore.h"
#include <chrono>
@interface KokoroTestSceneDelegate : UIResponder <UIWindowSceneDelegate>
@property(strong, nonatomic) UIWindow *window;
@end
@implementation KokoroTestSceneDelegate
- (void)scene:(UIScene *)scene willConnectToSession:(UISceneSession *)session options:(UISceneConnectionOptions *)options {
 self.window=[[UIWindow alloc] initWithWindowScene:(UIWindowScene *)scene];
 UIViewController *controller=[UIViewController new]; controller.view.backgroundColor=UIColor.whiteColor;
 UILabel *label=[[UILabel alloc] initWithFrame:CGRectMake(20,100,350,100)]; label.text=@"Testing offline Kokoro…";
 [controller.view addSubview:label]; self.window.rootViewController=controller; [self.window makeKeyAndVisible];
 dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0), ^{
   NSMutableArray *results=[NSMutableArray new];
   __block NSData *firstWave=nil;
   NSString *root=[NSBundle.mainBundle.resourcePath stringByAppendingPathComponent:@"KokoroModels"];
   auto loadStart=std::chrono::steady_clock::now();
   void *engine=MarginaliaKokoroCreate(root.UTF8String);
   double loadSeconds=std::chrono::duration<double>(std::chrono::steady_clock::now()-loadStart).count();
   if (engine) {
     for (NSDictionary *test in @[@{@"language":@"en", @"sid":@3, @"text":@"Hello. This speech is running directly on the iPhone."}, @{@"language":@"zh-CN",@"sid":@47,@"text":@"你好，这是在设备本机运行的普通话语音测试。"}, @{@"language":@"en-short",@"sid":@3,@"text":@"Bulleted list"}, @{@"language":@"zh-short",@"sid":@47,@"text":@"你好。"}]) {
       int64_t length=0; auto start=std::chrono::steady_clock::now();
       uint8_t *wav=MarginaliaKokoroGenerate(engine,[test[@"text"] UTF8String],[test[@"sid"] intValue],2,&length);
       double seconds=std::chrono::duration<double>(std::chrono::steady_clock::now()-start).count();
       BOOL valid=wav && length>44 && memcmp(wav,"RIFF",4)==0 && memcmp(wav+8,"WAVE",4)==0;
       if (valid && !firstWave) firstWave=[NSData dataWithBytes:wav length:length];
       if (valid) { NSString *path=[NSTemporaryDirectory() stringByAppendingPathComponent:[test[@"language"] stringByAppendingString:@".wav"]]; [[NSData dataWithBytes:wav length:length] writeToFile:path atomically:YES]; }
       [results addObject:@{@"language":test[@"language"], @"valid":@(valid), @"bytes":@(length), @"generationSeconds":@(seconds)}];
       MarginaliaKokoroFree(wav);
     }
     MarginaliaKokoroDestroy(engine);
   }
   NSString *documents=NSSearchPathForDirectoriesInDomains(NSDocumentDirectory,NSUserDomainMask,YES).firstObject;
   NSMutableDictionary *report=[@{@"engineLoaded":@(engine!=nullptr),@"loadSeconds":@(loadSeconds),@"speed":@2,@"results":results} mutableCopy];
   dispatch_async(dispatch_get_main_queue(), ^{
     NSError *error=nil;
     [[AVAudioSession sharedInstance] setCategory:AVAudioSessionCategoryPlayback mode:AVAudioSessionModeSpokenAudio options:0 error:&error];
     [[AVAudioSession sharedInstance] setActive:YES error:&error];
     AVAudioPlayer *audio=firstWave ? [[AVAudioPlayer alloc] initWithData:firstWave error:&error] : nil;
     [audio prepareToPlay];
     BOOL started=[audio play];
     dispatch_after(dispatch_time(DISPATCH_TIME_NOW,250*NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
       report[@"nativeFirstPlayStarted"]=@(started);
       report[@"nativePlaybackAdvanced"]=@(audio.currentTime>0.05);
       report[@"nativePlaybackTime"]=@(audio.currentTime);
       NSData *json=[NSJSONSerialization dataWithJSONObject:report options:NSJSONWritingPrettyPrinted error:nil];
       [json writeToFile:[documents stringByAppendingPathComponent:@"result.json"] atomically:YES];
       label.text=@"Offline Kokoro test complete";
       [audio stop];
     });
   });
 });
 }
@end
@interface KokoroTestDelegate : UIResponder <UIApplicationDelegate>
@end
@implementation KokoroTestDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)options { return YES; }
- (UISceneConfiguration *)application:(UIApplication *)application configurationForConnectingSceneSession:(UISceneSession *)session options:(UISceneConnectionOptions *)options {
 UISceneConfiguration *configuration=[[UISceneConfiguration alloc] initWithName:@"Default" sessionRole:session.role]; configuration.delegateClass=[KokoroTestSceneDelegate class]; return configuration;
}
@end
int main(int argc,char **argv) { @autoreleasepool { return UIApplicationMain(argc,argv,nil,NSStringFromClass([KokoroTestDelegate class])); } }
