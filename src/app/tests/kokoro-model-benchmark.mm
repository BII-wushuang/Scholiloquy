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
   NSString *resource=NSBundle.mainBundle.resourcePath;
   for (NSString *mode in @[@"Quantized", @"FullPrecision"]) {
     NSString *root=[resource stringByAppendingPathComponent:mode];
     auto loadStart=std::chrono::steady_clock::now();
     void *engine=MarginaliaKokoroCreate(root.UTF8String);
     double load=std::chrono::duration<double>(std::chrono::steady_clock::now()-loadStart).count();
     for (NSString *text in @[@"你好，这是在设备本机运行的普通话语音测试。", @"我们正在阅读一本很长的书。每一段文字都应该自然地衔接，让听书的过程更加流畅。在当前段落播放时，应用会提前准备下一段语音，减少等待的时间。", @"接下来的内容继续介绍新的观点。读者可以一边听书，一边查看原文，随时暂停、继续，或者选择自己喜欢的声音和朗读速度。我们希望每次切换段落时都能保持连贯。" ]) {
       auto start=std::chrono::steady_clock::now(); int64_t length=0;
       uint8_t *wav=engine ? MarginaliaKokoroGenerate(engine,text.UTF8String,47,1.25,&length) : nullptr;
       double inference=std::chrono::duration<double>(std::chrono::steady_clock::now()-start).count();
       BOOL valid=wav && length>44 && memcmp(wav,"RIFF",4)==0;
       uint32_t sampleRate=0; if(valid) memcpy(&sampleRate,wav+24,4);
       double duration=sampleRate ? double(length-44)/(2*sampleRate) : 0;
       [results addObject:@{@"model":mode,@"characters":@(text.length),@"loadSeconds":@(load),@"inferenceSeconds":@(inference),@"audioSeconds":@(duration),@"valid":@(valid)}];
       MarginaliaKokoroFree(wav);
     }
     MarginaliaKokoroDestroy(engine);
   }
   NSString *documents=NSSearchPathForDirectoriesInDomains(NSDocumentDirectory,NSUserDomainMask,YES).firstObject;
   NSData *json=[NSJSONSerialization dataWithJSONObject:@{@"speed":@1.25,@"language":@"Mandarin",@"results":results} options:NSJSONWritingPrettyPrinted error:nil];
   [json writeToFile:[documents stringByAppendingPathComponent:@"benchmark.json"] atomically:YES];
   dispatch_async(dispatch_get_main_queue(), ^{ label.text=@"Kokoro benchmark complete"; });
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
