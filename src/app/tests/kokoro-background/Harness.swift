import UIKit
import Tauri
import MediaPlayer

@main final class TestApp: UIResponder, UIApplicationDelegate {
    func application(_ app: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool { true }
    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Test", sessionRole: session.role); config.delegateClass = TestScene.self; return config
    }
}
final class TestScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var timer: Timer?
    private var observations = [[String: Any]]()
    private var ticks = 0
    private var deadline: Date?
    private let testingTimer = ProcessInfo.processInfo.arguments.contains("--sleep-timer")

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        let window = UIWindow(windowScene: scene as! UIWindowScene); window.rootViewController = UIViewController(); window.rootViewController?.view.backgroundColor = .white; window.makeKeyAndVisible(); self.window = window
        let texts = (0..<(testingTimer ? 60 : 6)).map { _ in "你好，这是在设备本机运行的普通话语音测试。" }
        try! KokoroNarration.shared.operation(Invoke(["action":"start","id":"native-test","passages":texts,"voice":"zf_xiaoxiao","speed":1.25]) { _ in })
        timer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            guard let self else { return }; self.ticks += 1
            // After arming the timer, leave narration alone. Reading Now Playing
            // independently verifies that native playback stopped without a UI poll.
            if let deadline = self.deadline,
               MPNowPlayingInfoCenter.default().nowPlayingInfo != nil,
               Date().timeIntervalSince(deadline) < 5 { return }
            try! KokoroNarration.shared.operation(Invoke(["action":"status","id":"native-test"]) { state in
                var row = state; row["background"] = UIApplication.shared.applicationState == .background
                if let deadline = self.deadline {
                    row["secondsAfterDeadline"] = Date().timeIntervalSince(deadline)
                    row["metadataCleared"] = MPNowPlayingInfoCenter.default().nowPlayingInfo == nil
                } else if self.testingTimer && UIApplication.shared.applicationState == .background && state["state"] as? String == "playing" {
                    let deadline = Date().addingTimeInterval(1)
                    self.deadline = deadline
                    try! KokoroNarration.shared.operation(Invoke(["action":"sleepTimer", "id":"native-test",
                        "sleepDeadline": deadline.timeIntervalSince1970 * 1000]) { _ in })
                }
                self.observations.append(row)
                let url = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("background-result.json")
                try! JSONSerialization.data(withJSONObject:self.observations).write(to:url, options:.atomic)
                if state["state"] as? String == "idle" || self.ticks > (self.testingTimer ? 1200 : 240) { self.timer?.invalidate() }
            })
        }
    }
}
