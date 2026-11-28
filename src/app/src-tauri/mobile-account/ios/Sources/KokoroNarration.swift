import AVFoundation
import Foundation
import MediaPlayer
import Tauri
import UIKit

private struct NarrationOptions: Decodable {
    let action: String
    let id: String
    let passages: [String]?
    let voice: String?
    let morePages: Bool?
    let speed: Double?
    let direction: Int?
    let sleepDeadline: Double? // Unix milliseconds from the reader
}

// Entire text queue and two-passage audio lookahead live natively, so neither
// WebView timers nor a chapter navigation callback is needed while locked.
final class KokoroNarration: NSObject, AVAudioPlayerDelegate {
    static let shared = KokoroNarration()
    private var id = ""
    private var generation = 0
    private var passages = [String]()
    private var morePages = false
    private var queuedCharacters = 0
    private var voice = "af_heart"
    private var speed = 1.0
    private var index = 0
    private var active = false
    private var paused = false
    private var error: String?
    private var player: AVAudioPlayer?
    private var buffers = [Int: AVAudioPlayer]()
    private var scheduled: AVAudioPlayer?
    private var generating = false
    private var task = UIBackgroundTaskIdentifier.invalid
    private var observers = [NSObjectProtocol]()
    private var resumeAfterInterruption = false
    private var sleepDeadline: Date?
    private var sleepWork: DispatchWorkItem?
    private var cancelled = [String]()

    private override init() {
        super.init()
        let commands = MPRemoteCommandCenter.shared()
        commands.playCommand.addTarget { [weak self] _ in DispatchQueue.main.async { self?.resume() }; return .success }
        commands.pauseCommand.addTarget { [weak self] _ in DispatchQueue.main.async { self?.pause() }; return .success }
        commands.togglePlayPauseCommand.addTarget { [weak self] _ in
            guard let self else { return .commandFailed }
            DispatchQueue.main.async { if self.paused { self.resume() } else { self.pause() } }; return .success
        }
        commands.nextTrackCommand.addTarget { [weak self] _ in DispatchQueue.main.async { self?.skip(1) }; return .success }
        commands.previousTrackCommand.addTarget { [weak self] _ in DispatchQueue.main.async { self?.skip(-1) }; return .success }
        observers.append(NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            guard let self, let value = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: value) else { return }
            if type == .began { self.resumeAfterInterruption = self.active && !self.paused; self.pause() }
            else if self.resumeAfterInterruption {
                self.resumeAfterInterruption = false
                let flags = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
                if AVAudioSession.InterruptionOptions(rawValue: flags).contains(.shouldResume) { self.resume() }
            }
        })
        observers.append(NotificationCenter.default.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] note in
            if (note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt) == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue { self?.pause() }
        })
    }
    private var status: String { error != nil ? "error" : !active ? "idle" : paused ? "paused" : player?.isPlaying == true ? "playing" : "loading" }
    private func snapshot() -> [String: Any] { ["state": status, "index": index, "error": error ?? ""] }
    private func metadata() {
        guard active else { MPNowPlayingInfoCenter.default().nowPlayingInfo = nil; return }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [
            MPMediaItemPropertyTitle: "Scholiloquy", MPMediaItemPropertyArtist: "Kokoro",
            MPMediaItemPropertyPlaybackDuration: player?.duration ?? 0,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: player?.currentTime ?? 0,
            MPNowPlayingInfoPropertyPlaybackRate: status == "playing" ? 1.0 : 0.0,
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
        ]
    }
    private func beginTask() {
        if task == .invalid {
            task = UIApplication.shared.beginBackgroundTask(withName: "Kokoro passage preparation") { [weak self] in self?.stop() }
        }
    }
    private func endTask() { if task != .invalid { UIApplication.shared.endBackgroundTask(task); task = .invalid } }
    private func setSleepDeadline(_ milliseconds: Double?) {
        sleepWork?.cancel()
        sleepWork = nil
        sleepDeadline = milliseconds.map { Date(timeIntervalSince1970: $0 / 1000) }
        guard let deadline = sleepDeadline else { return }
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.sleepDeadline == deadline else { return }
            self.stop()
        }
        sleepWork = work
        DispatchQueue.main.asyncAfter(wallDeadline: .now() + max(0, deadline.timeIntervalSinceNow), execute: work)
    }
    // A paused app can be suspended past the deadline. Check before restarting audio.
    private func canContinue() -> Bool {
        if let deadline = sleepDeadline, deadline <= Date() { stop() }
        return active
    }
    private func clearAudio() {
        player?.stop()
        player = nil
        scheduled?.stop()
        scheduled = nil
        buffers.removeAll()
    }
    private func stop() {
        setSleepDeadline(nil)
        generation += 1; active = false; paused = false
        clearAudio(); passages.removeAll(); generating = false
        endTask(); metadata()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
    private func fail(_ message: String) { stop(); error = message }
    private func activateAudio() throws {
        let session = AVAudioSession.sharedInstance()
        if session.category != .playback || session.mode != .spokenAudio { try session.setCategory(.playback, mode: .spokenAudio) }
        try session.setActive(true)
    }
    private func pause() {
        guard active else { return }
        paused = true
        player?.pause()
        scheduled?.stop()
        scheduled?.currentTime = 0
        scheduled = nil
        endTask(); metadata()
    }
    private func resume() {
        guard canContinue() else { return }
        do { try activateAudio(); paused = false; if let player { if !player.play() { throw NSError(domain: "Kokoro", code: 8) } }; drive() }
        catch { fail("Could not resume narration.") }
    }
    private func skip(_ direction: Int) {
        guard active else { return }
        generation += 1; clearAudio(); generating = false
        index = max(0, min(passages.count, index + direction)); drive()
    }
    private func drive() {
        guard canContinue() else { return }
        if index >= passages.count {
            if !morePages { stop() }
            return
        }
        if !paused && player == nil {
            if let audio = buffers.removeValue(forKey: index) {
                do {
                    if audio !== scheduled {
                        try activateAudio()
                        guard audio.play() else { throw NSError(domain: "Kokoro", code: 9) }
                    }
                    scheduled = nil
                    player = audio; endTask(); metadata()
                } catch { fail("Could not play narration."); return }
            } else { beginTask() }
        }
        // Schedule on the audio device clock while the preceding passage plays.
        // The completion delegate advances the book position, independent of the handoff.
        if !paused, scheduled == nil, let current = player, current.isPlaying,
           let next = buffers[index + 1] {
            let remaining = current.duration - current.currentTime
            if remaining > 0.05, next.play(atTime: current.deviceCurrentTime + remaining) {
                scheduled = next
            }
        }
        guard !generating else { return }
        let needed = (index..<min(index + 3, passages.count)).first { buffers[$0] == nil && !($0 == index && player != nil) }
        guard let next = needed else { return }
        generating = true
        let token = generation
        OnDeviceKokoro.shared.generate(text: passages[next], voice: voice, speed: speed) { [weak self] result in
            guard let self, token == self.generation, self.active else { return }
            self.generating = false
            switch result {
            case .success(let data):
                do {
                    let audio = try AVAudioPlayer(data: data)
                    audio.delegate = self
                    if !self.paused && self.player != nil { audio.prepareToPlay() }
                    self.buffers[next] = audio
                    self.drive()
                } catch { self.fail("Could not prepare narration audio.") }
            case .failure(let error): self.fail(error.localizedDescription)
            }
        }
    }
    func operation(_ invoke: Invoke) throws {
        let options = try invoke.parseArgs(NarrationOptions.self)
        DispatchQueue.main.async {
            switch options.action {
            case "start":
                guard !self.cancelled.contains(options.id) else { invoke.resolve(["state": "idle", "index": 0]); return }
                guard let passages = options.passages, !passages.isEmpty, passages.count <= 100000,
                      passages.allSatisfy({ !$0.isEmpty && $0.count <= 2000 }),
                      passages.reduce(0, { $0 + $1.count }) <= 10000000,
                      let voice = options.voice, let speed = options.speed, speed.isFinite, (0.5...2).contains(speed) else {
                    invoke.reject("The narration queue is invalid."); return
                }
                self.stop(); self.id = options.id; self.error = nil; self.passages = passages
                self.morePages = options.morePages ?? false
                self.queuedCharacters = passages.reduce(0) { $0 + $1.count }
                self.voice = voice; self.speed = speed; self.index = 0; self.active = true
                self.setSleepDeadline(options.sleepDeadline)
                self.beginTask(); self.drive()
            case "stop":
                self.cancelled.append(options.id); if self.cancelled.count > 128 { self.cancelled.removeFirst() }
                if self.id == options.id { self.stop() }
            default:
                guard self.id == options.id else { invoke.resolve(["state": "idle", "index": 0]); return }
                guard self.canContinue() else { invoke.resolve(self.snapshot()); return }
                switch options.action {
                case "append":
                    guard self.morePages, let batch = options.passages,
                          self.passages.count + batch.count <= 100000,
                          batch.allSatisfy({ !$0.isEmpty && $0.count <= 2000 }) else {
                        invoke.reject("The narration queue is invalid."); return
                    }
                    let characters = batch.reduce(0) { $0 + $1.count }
                    guard self.queuedCharacters + characters <= 10000000 else {
                        invoke.reject("The narration queue is too long."); return
                    }
                    self.passages.append(contentsOf: batch)
                    self.queuedCharacters += characters
                    self.morePages = options.morePages ?? false
                    self.drive()
                case "sleepTimer": self.setSleepDeadline(options.sleepDeadline)
                case "pause": self.pause()
                case "resume": self.resume()
                case "skip": self.skip((options.direction ?? 1) < 0 ? -1 : 1)
                case "status": break
                default: invoke.reject("Unknown narration command."); return
                }
            }
            invoke.resolve(self.snapshot())
        }
    }
    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        guard self.player === player, active else { return }
        self.player = nil
        if flag { index += 1; drive() } else { fail("Narration playback stopped unexpectedly.") }
    }
    func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        if self.player === player { fail("Could not decode narration audio.") }
    }
}
