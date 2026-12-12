import UIKit
import AVFoundation
import Capacitor

class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        MMUAudio.shared.start()
        return true
    }

    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }

    func application(
        _ application: UIApplication,
        supportedInterfaceOrientationsFor window: UIWindow?
    ) -> UIInterfaceOrientationMask {
        ApplicationDelegateProxy.shared.application(application, supportedInterfaceOrientationsFor: window)
    }
}

/// MMU's sound on iPhone. A music app has to play like one: through the speaker even with the ring switch on silent,
/// on with the screen locked (sleep journeys), mixed with nothing else, and back on by itself after a call, Siri or an alarm.
/// In Safari the web page had to fake this with a hidden silent track, which could knock the sound out; here iOS does it properly.
final class MMUAudio {
    static let shared = MMUAudio()
    private init() {}

    func start() {
        activate()
        let nc = NotificationCenter.default
        nc.addObserver(self, selector: #selector(interrupted(_:)), name: AVAudioSession.interruptionNotification, object: nil)
        nc.addObserver(self, selector: #selector(reset), name: AVAudioSession.mediaServicesWereResetNotification, object: nil)
        nc.addObserver(self, selector: #selector(reset), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    private func activate() {
        let s = AVAudioSession.sharedInstance()
        do {
            // The mic (singing, tuning) needs playAndRecord; WebKit switches to it while the mic is on and back after.
            if s.category != .playback && s.category != .playAndRecord {
                try s.setCategory(.playback, mode: .default, options: [])
            }
            try s.setActive(true)
        } catch {
            NSLog("MMU audio session: \(error.localizedDescription)")
        }
    }

    @objc private func interrupted(_ n: Notification) {
        guard let raw = n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        if type == .ended { activate() }
    }

    @objc private func reset() { activate() }
}
