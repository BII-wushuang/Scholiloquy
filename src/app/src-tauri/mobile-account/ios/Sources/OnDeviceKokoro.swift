import AVFoundation
import Foundation
import KokoroCore
import Tauri

private struct KokoroSpeechOptions: Decodable {
    let text: String
    let voice: String
    let speed: Double
}

// The Expo demo's model → phonemes/tokens → ONNX → WAV pipeline is hosted
// natively in the Tauri app. sherpa supplies real offline English/Mandarin G2P.
final class OnDeviceKokoro {
    static let shared = OnDeviceKokoro()
    private let queue = DispatchQueue(label: "com.shuangwu.marginalia.kokoro", qos: .userInitiated)
    private var engine: UnsafeMutableRawPointer?
    private static let voiceNames = "af_alloy af_aoede af_bella af_heart af_jessica af_kore af_nicole af_nova af_river af_sarah af_sky am_adam am_echo am_eric am_fenrir am_liam am_michael am_onyx am_puck am_santa bf_alice bf_emma bf_isabella bf_lily bm_daniel bm_fable bm_george bm_lewis ef_dora em_alex ff_siwis hf_alpha hf_beta hm_omega hm_psi if_sara im_nicola jf_alpha jf_gongitsune jf_nezumi jf_tebukuro jm_kumo pf_dora pm_alex pm_santa zf_xiaobei zf_xiaoni zf_xiaoxiao zf_xiaoyi zm_yunjian zm_yunxi zm_yunxia zm_yunyang em_santa".split(separator: " ").map(String.init)
    private static let voices: [[String: Any]] = voiceNames.enumerated().compactMap { sid, id in
        guard let first = id.first, "abz".contains(first) else { return nil }
        return ["id": id, "speaker": sid, "name": String(id.dropFirst(3)).capitalized,
                "language": first == "z" ? "zh-CN" : first == "b" ? "en-GB" : "en-US",
                "gender": id.dropFirst().first == "f" ? "female" : "male"]
    }

    private func prepare() throws {
        if engine != nil { return }
        guard let resource = Bundle.main.resourceURL else {
            throw NSError(domain: "Kokoro", code: 1, userInfo: [NSLocalizedDescriptionKey: "The bundled Kokoro voice pack is unavailable."])
        }
        let directory = resource.appendingPathComponent("assets/KokoroModels")
        guard FileManager.default.fileExists(atPath: directory.appendingPathComponent("model.onnx").path) else {
            throw NSError(domain: "Kokoro", code: 2, userInfo: [NSLocalizedDescriptionKey: "This build is missing its on-device Kokoro model."])
        }
        engine = directory.path.withCString { MarginaliaKokoroCreate($0) }
        guard engine != nil else {
            throw NSError(domain: "Kokoro", code: 3, userInfo: [NSLocalizedDescriptionKey: "Kokoro could not load on this device. Close other apps and try again."])
        }
    }

    func prepare(_ invoke: Invoke) {
        queue.async {
            do {
                try self.prepare()
                DispatchQueue.main.async { invoke.resolve(["voices": Self.voices, "onDevice": true]) }
            } catch {
                DispatchQueue.main.async { invoke.reject(error.localizedDescription) }
            }
        }
    }

    func generate(text: String, voice: String, speed: Double, completion: @escaping (Result<Data, Error>) -> Void) {
        let queuedAt = CFAbsoluteTimeGetCurrent()
        queue.async {
            do {
                guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                      text.count <= 2000, speed.isFinite, (0.5...2).contains(speed),
                      let selected = Self.voices.first(where: { $0["id"] as? String == voice }),
                      let sid = selected["speaker"] as? Int else {
                    throw NSError(domain: "Kokoro", code: 4, userInfo: [NSLocalizedDescriptionKey: "Choose a valid Kokoro voice, text, and speed."])
                }
                let startedAt = CFAbsoluteTimeGetCurrent()
                try self.prepare()
                let inferenceAt = CFAbsoluteTimeGetCurrent()
                var length: Int64 = 0
                let buffer = text.withCString { MarginaliaKokoroGenerate(self.engine, $0, Int32(sid), Float(speed), &length) }
                guard let buffer, length > 44, length <= 64 * 1024 * 1024 else {
                    if let buffer { MarginaliaKokoroFree(buffer) }
                    throw NSError(domain: "Kokoro", code: 4, userInfo: [NSLocalizedDescriptionKey: "Kokoro could not generate this passage."])
                }
                let data = Data(bytes: buffer, count: Int(length))
                MarginaliaKokoroFree(buffer)
                NSLog("Kokoro timing: queue=%.3f model=%.3f inference=%.3f bytes=%d", startedAt - queuedAt, inferenceAt - startedAt, CFAbsoluteTimeGetCurrent() - inferenceAt, data.count)
                DispatchQueue.main.async { completion(.success(data)) }
            } catch { DispatchQueue.main.async { completion(.failure(error)) } }
        }
    }

    func speech(_ invoke: Invoke, stored: Bool = false) throws {
        let options = try invoke.parseArgs(KokoroSpeechOptions.self)
        generate(text: options.text, voice: options.voice, speed: options.speed) { result in
            switch result {
            case .success(let data):
                if stored { invoke.resolve(["audioId": KokoroPlayback.shared.store(data)]) }
                else { invoke.resolve(["wav": data.base64EncodedString()]) }
            case .failure(let error): invoke.reject(error.localizedDescription)
            }
        }
    }

    deinit { if let engine { MarginaliaKokoroDestroy(engine) } }
}


// Native playback avoids WebKit's first-play audio-session handoff. All state
// lives on the main queue; synthesis and prefetch never change the audio session.
private struct KokoroAudioOptions: Decodable {
    let action: String
    let id: String
    let wav: String?
    let audioId: String?
}
final class KokoroPlayback: NSObject, AVAudioPlayerDelegate {
    static let shared = KokoroPlayback()
    private var player: AVAudioPlayer?
    private var id: String?
    private var state = "stopped"
    private var cancelled = [String]()
    private var buffers = [String: Data]()
    private var bufferOrder = [String]()
    private var completion: Invoke?
    // Main queue only. Bound memory to the current/prefetched passages.
    func store(_ data: Data) -> String {
        let token = UUID().uuidString
        buffers[token] = data
        bufferOrder.append(token)
        while bufferOrder.count > 3 { buffers.removeValue(forKey: bufferOrder.removeFirst()) }
        return token
    }
    private func finish(_ state: String) {
        self.state = state
        completion?.resolve(["state": state])
        completion = nil
    }

    func operation(_ invoke: Invoke) throws {
        let options = try invoke.parseArgs(KokoroAudioOptions.self)
        DispatchQueue.main.async {
            do {
                switch options.action {
                case "play":
                    if self.cancelled.contains(options.id) { invoke.resolve(["state": "stopped"]); return }
                    let data: Data?
                    if let audioId = options.audioId {
                        data = self.buffers.removeValue(forKey: audioId)
                        self.bufferOrder.removeAll { $0 == audioId }
                    } else if let encoded = options.wav, encoded.count <= 90 * 1024 * 1024 {
                        data = Data(base64Encoded: encoded)
                    } else { data = nil }
                    guard let data, data.count > 44 else {
                        throw NSError(domain: "Kokoro", code: 5, userInfo: [NSLocalizedDescriptionKey: "Invalid narration audio."])
                    }
                    self.finish("stopped")
                    self.player?.stop()
                    self.player = nil
                    self.id = options.id
                    self.state = "loading"
                    let session = AVAudioSession.sharedInstance()
                    if session.category != .playback || session.mode != .spokenAudio {
                        try session.setCategory(.playback, mode: .spokenAudio)
                    }
                    try session.setActive(true)
                    let player = try AVAudioPlayer(data: data)
                    player.delegate = self
                    player.prepareToPlay()
                    guard player.play() else {
                        throw NSError(domain: "Kokoro", code: 6, userInfo: [NSLocalizedDescriptionKey: "Could not start narration audio."])
                    }
                    self.player = player
                    self.state = "playing"
                case "pause":
                    if self.id == options.id { self.player?.pause(); self.state = "paused" }
                case "resume":
                    if self.id == options.id, let player = self.player {
                        guard player.play() else {
                            throw NSError(domain: "Kokoro", code: 7, userInfo: [NSLocalizedDescriptionKey: "Could not resume narration audio."])
                        }
                        self.state = "playing"
                    }
                case "wait":
                    if self.id == options.id && ["playing", "paused"].contains(self.state) {
                        self.completion?.resolve(["state": "stopped"])
                        self.completion = invoke
                        return
                    }
                case "release":
                    if let token = options.audioId {
                        self.buffers.removeValue(forKey: token)
                        self.bufferOrder.removeAll { $0 == token }
                    }
                case "stop":
                    self.cancelled.append(options.id)
                    if self.cancelled.count > 128 { self.cancelled.removeFirst() }
                    if self.id == options.id { self.player?.stop(); self.player = nil; self.finish("stopped") }
                case "status": break
                default: invoke.reject("Unknown narration control."); return
                }
                invoke.resolve(["state": self.id == options.id ? self.state : "stopped"])
            } catch {
                if self.id == options.id { self.player?.stop(); self.player = nil; self.finish("error") }
                invoke.reject(error.localizedDescription)
            }
        }
    }
    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        guard self.player === player else { return }
        finish(flag ? "ended" : "error")
    }
    func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        guard self.player === player else { return }
        finish("error")
    }
}
