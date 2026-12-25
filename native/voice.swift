// Voice mode: listens and speaks through one audio engine, so Duo can cancel its own voice and be
// talked over. Commands come in and events go out as JSON lines. Everything stays on this Mac.
import AVFoundation
import Foundation
import Speech

// One thing the user says, from first word to pause.
final class Hearing: @unchecked Sendable {
  let feeder: Feeder
  let path: String
  private let analyzer: SpeechAnalyzer
  private let sink: AsyncStream<AnalyzerInput>.Continuation
  private var results: Task<Void, Never>?
  private let lock = NSLock()
  private var done = ""
  private var live = ""
  var text: String { lock.withLock { Hearing.join(done, live).trimmingCharacters(in: .whitespacesAndNewlines) } }

  static func join(_ a: String, _ b: String) -> String { a.isEmpty || b.isEmpty || a.last!.isWhitespace || b.first!.isWhitespace ? a + b : a + " " + b }

  init(locale: Locale, hints: [String], dir: String, heard: @escaping @Sendable (Hearing) -> Void) async throws {
    let words = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults], attributeOptions: [])
    guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [words]) else { throw NSError(domain: "Duo", code: 2, userInfo: [NSLocalizedDescriptionKey: "The speech model is not ready."]) }
    analyzer = SpeechAnalyzer(modules: [words])
    let (input, sink) = AsyncStream<AnalyzerInput>.makeStream()
    self.sink = sink
    path = dir + "/" + UUID().uuidString + ".caf"
    feeder = Feeder(format, sink)
    feeder.quiet = true
    feeder.file = try? AVAudioFile(forWriting: URL(fileURLWithPath: path), settings: format.settings, commonFormat: format.commonFormat, interleaved: format.isInterleaved)
    if !hints.isEmpty { let c = AnalysisContext(); c.contextualStrings[.general] = hints; try? await analyzer.setContext(c) }
    results = Task { [weak self] in
      do {
        for try await r in words.results {
          guard let self else { return }
          let t = String(r.text.characters)
          self.lock.withLock { if r.isFinal { self.done = Hearing.join(self.done, t); self.live = "" } else { self.live = t } }
          heard(self)
        }
      } catch {}
    }
    try await analyzer.start(inputSequence: input)
  }
  func finish() async -> String {
    feeder.file = nil
    sink.finish()
    try? await analyzer.finalizeAndFinishThroughEndOfInput()
    await results?.value
    return text
  }
  func drop() { Task { feeder.file = nil; sink.finish(); await analyzer.cancelAndFinishNow(); try? FileManager.default.removeItem(atPath: path) } }
}

final class VoiceMode: @unchecked Sendable {
  let q = DispatchQueue(label: "duo.voice")
  let engine = AVAudioEngine()
  let player = AVAudioPlayerNode()
  let synth = AVSpeechSynthesizer()
  let locale: Locale, hints: [String], dir: String, test: Bool
  var voice: AVSpeechSynthesisVoice?
  var rate = AVSpeechUtteranceDefaultSpeechRate
  // listening
  let swap = NSLock()
  var now: Hearing?, spare: Hearing?
  var muted = false, closing = false, cancels = false
  var lastText = "", textAt = Date(), loudAt = Date.distantPast, bornAt = Date(), floor: Float = -55
  // speaking
  var queue: [(id: Int, text: String, file: String?)] = []
  var turn = 0, speaking = false, outstanding = 0, rendering = false
  var said: [(at: Date, words: Set<String>)] = []
  var quietSince = Date.distantPast

  init(locale: Locale, hints: [String], dir: String, test: Bool) { self.locale = locale; self.hints = hints; self.dir = dir; self.test = test }

  static func bestVoice(_ id: String?) -> AVSpeechSynthesisVoice? {
    if let id, let v = AVSpeechSynthesisVoice(identifier: id) { return v }
    let mine = AVSpeechSynthesisVoice.speechVoices().filter { $0.language == AVSpeechSynthesisVoice.currentLanguageCode() && !$0.voiceTraits.contains(.isNoveltyVoice) && !$0.voiceTraits.contains(.isPersonalVoice) }
    func score(_ v: AVSpeechSynthesisVoice) -> Int { v.quality.rawValue * 10 + (v.identifier.contains("neural") || v.quality == .premium ? 5 : 0) + (v.identifier.contains("_premium") ? 2 : 0) }
    return mine.max { score($0) < score($1) }
  }
  static func voices() {
    let lang = String(AVSpeechSynthesisVoice.currentLanguageCode().prefix(2))
    let list = AVSpeechSynthesisVoice.speechVoices().filter { $0.language.hasPrefix(lang) && !$0.voiceTraits.contains(.isNoveltyVoice) && !$0.identifier.contains("eloquence") && !$0.identifier.contains("speech.synthesis") }
    out(["type": "voices", "best": bestVoice(nil)?.identifier ?? "", "voices": list.map { ["id": $0.identifier, "name": $0.name, "language": $0.language, "quality": $0.quality.rawValue] }])
  }

  func make() async throws -> Hearing { try await Hearing(locale: locale, hints: hints, dir: dir) { [weak self] h in self?.q.async { self?.heard(h) } } }

  func start(voice id: String?, rate r: Float) async throws {
    voice = Self.bestVoice(id)
    rate = AVSpeechUtteranceDefaultSpeechRate * r
    now = try await make(); spare = try await make()
    if !test { try open() }
    let timer = DispatchSource.makeTimerSource(queue: q)
    timer.schedule(deadline: .now(), repeating: 0.1)
    timer.setEventHandler { [weak self] in self?.tick(); _ = timer }
    timer.resume()
    out(["type": "ready", "cancels": cancels])
  }

  // ---- sound in and out ----
  func open() throws {
    let input = engine.inputNode
    if !cancels { do { try input.setVoiceProcessingEnabled(true); cancels = true } catch { cancels = false } }
    if cancels { input.voiceProcessingOtherAudioDuckingConfiguration = .init(enableAdvancedDucking: false, duckingLevel: .min) }
    let f = input.outputFormat(forBus: 0)
    guard f.sampleRate > 0, f.channelCount > 0 else { throw NSError(domain: "Duo", code: 1, userInfo: [NSLocalizedDescriptionKey: "No microphone was found."]) }
    if player.engine == nil { engine.attach(player) }
    engine.connect(player, to: engine.mainMixerNode, format: AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 1))
    input.removeTap(onBus: 0)
    input.installTap(onBus: 0, bufferSize: 2048, format: f) { [weak self] b, _ in self?.hear(b) }
    engine.mainMixerNode.removeTap(onBus: 0)
    engine.mainMixerNode.installTap(onBus: 0, bufferSize: 2048, format: nil) { [weak self] b, _ in
      guard let self, self.speaking else { return }
      self.level(b, "out")
    }
    engine.prepare()
    try engine.start()
    player.play()
  }
  var levelAt = Date.distantPast
  func db(_ b: AVAudioPCMBuffer) -> Float {
    guard let p = b.floatChannelData?[0], b.frameLength > 0 else { return -100 }
    var sum: Float = 0
    for i in 0..<Int(b.frameLength) { sum += p[i * b.stride] * p[i * b.stride] }
    return 20 * log10(max(sqrt(sum / Float(b.frameLength)), 0.00001))
  }
  func level(_ b: AVAudioPCMBuffer, _ way: String) {
    guard Date().timeIntervalSince(levelAt) > 0.07 else { return }
    levelAt = Date()
    out(["type": "level", "way": way, "level": Double(max(0, min(1, (db(b) + 55) / 45)))])
  }
  // The echo-cancelled microphone has several channels; the first is the clean one.
  func hear(_ raw: AVAudioPCMBuffer) {
    guard !muted, let b = Self.first(raw) else { return }
    if !cancels && !test && speaking { return } // without echo cancelling Duo would hear itself
    let d = db(b)
    floor = d < floor ? floor * 0.8 + d * 0.2 : min(floor + 0.02, -30)
    if d > max(floor + 9, -52) { q.async { self.loudAt = Date() } }
    if !speaking { level(b, "in") }
    swap.withLock { now?.feeder.feed(b) }
  }
  static func first(_ b: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
    guard b.format.channelCount > 1 else { return b }
    guard let f = AVAudioFormat(standardFormatWithSampleRate: b.format.sampleRate, channels: 1), let o = AVAudioPCMBuffer(pcmFormat: f, frameCapacity: b.frameLength), let from = b.floatChannelData?[0], let to = o.floatChannelData?[0] else { return nil }
    for i in 0..<Int(b.frameLength) { to[i] = from[i * b.stride] }
    o.frameLength = b.frameLength
    return o
  }

  // ---- noticing when the user starts and stops ----
  static func words(_ t: String) -> [String] { t.lowercased().split { !$0.isLetter && !$0.isNumber && $0 != "'" }.map(String.init) }
  func echo(_ t: String) -> Bool {
    let w = Self.words(t); guard !w.isEmpty else { return true }
    let mine = said.filter { Date().timeIntervalSince($0.at) < 20 }.reduce(into: Set<String>()) { $0.formUnion($1.words) }
    return Double(w.filter(mine.contains).count) / Double(w.count) > 0.7
  }
  func heard(_ h: Hearing) {
    guard h === now else { return }
    let t = h.text
    guard t != lastText else { return }
    lastText = t; textAt = Date()
    if speaking {
      let w = Self.words(t)
      let order = w.count <= 3 && w.contains { ["stop", "wait", "pause", "quiet"].contains($0) }
      guard order || (w.count >= 2 && !echo(t)) else { return }
      hush()
      out(["type": "interrupted"])
    }
    out(["type": "partial", "text": t])
  }
  func tick() {
    guard !closing, let h = now else { return }
    let t = h.text, still = Date().timeIntervalSince(textAt), quiet = Date().timeIntervalSince(loudAt)
    if t.isEmpty || speaking {
      // Nothing said for a while: start afresh so an idle room does not fill memory or disk.
      if still > 25, quiet > 2, Date().timeIntervalSince(bornAt) > 25 { next()?.drop() }
      return
    }
    guard still > 0.9, quiet > 1.1 || still > 2.6, let old = next() else { return }
    let afterSpeech = Date().timeIntervalSince(quietSince) < 2.5
    Task {
      let text = await old.finish()
      self.q.async {
        if text.isEmpty || (afterSpeech && self.echo(text)) { try? FileManager.default.removeItem(atPath: old.path); out(["type": "partial", "text": ""]) } else { out(["type": "utterance", "text": text, "file": old.path]) }
      }
    }
  }
  func next() -> Hearing? {
    guard let s = spare else { return nil }
    let old = swap.withLock { () -> Hearing? in let o = now; now = s; return o }
    spare = nil; lastText = ""; textAt = Date(); bornAt = Date()
    Task { let h = try? await self.make(); self.q.async { if self.closing { h?.drop() } else { self.spare = h } } }
    return old
  }

  // ---- speaking ----
  func say(_ id: Int, _ text: String, _ file: String?) {
    if !speaking { speaking = true; lastText = now?.text ?? ""; out(["type": "speaking"]) }
    said.append((Date(), Set(Self.words(text)))); if said.count > 40 { said.removeFirst() }
    queue.append((id, text, file)); render()
  }
  func render() {
    guard !rendering, !queue.isEmpty else { return }
    rendering = true
    let mine = turn, item = queue.removeFirst()
    if let f = item.file, let a = try? AVAudioFile(forReading: URL(fileURLWithPath: f)), let b = AVAudioPCMBuffer(pcmFormat: a.processingFormat, frameCapacity: AVAudioFrameCount(a.length)), (try? a.read(into: b)) != nil, let c = Self.float(b) {
      try? FileManager.default.removeItem(atPath: f)
      out(["type": "saying", "id": item.id, "text": item.text])
      outstanding += 1; rendering = false
      let played = { @Sendable in self.q.async { guard mine == self.turn else { return }; self.outstanding -= 1; self.said.append((Date(), Set(Self.words(item.text)))); self.ended() } }
      if test { q.asyncAfter(deadline: .now() + 0.4, execute: played) } else { player.scheduleBuffer(c, completionCallbackType: .dataPlayedBack) { _ in played() } }
      render()
      return
    }
    let u = AVSpeechUtterance(string: item.text); u.voice = voice; u.rate = rate
    out(["type": "saying", "id": item.id, "text": item.text])
    var over = false
    synth.write(u) { [weak self] b in
      guard let self, let p = b as? AVAudioPCMBuffer else { return }
      let copy = p.frameLength > 0 ? Self.float(p) : nil
      self.q.async {
        guard mine == self.turn, !over else { return }
        if let copy {
          self.outstanding += 1
          let played = { @Sendable in self.q.async { guard mine == self.turn else { return }; self.outstanding -= 1; self.ended() } }
          if self.test { self.q.asyncAfter(deadline: .now() + 0.01, execute: played) } else { self.player.scheduleBuffer(copy, completionCallbackType: .dataPlayedBack) { _ in played() } }
        } else { over = true; self.rendering = false; self.said.append((Date(), Set(Self.words(item.text)))); self.render(); self.ended() }
      }
    }
  }
  func ended() {
    guard speaking, !rendering, queue.isEmpty, outstanding == 0 else { return }
    speaking = false; quietSince = Date(); textAt = Date()
    if let h = now, !h.text.isEmpty, echo(h.text) { next()?.drop() }
    out(["type": "spoken"])
  }
  func hush() {
    guard speaking else { return }
    turn += 1; queue = []; outstanding = 0; rendering = false; speaking = false; quietSince = Date()
    synth.stopSpeaking(at: .immediate)
    if !test { player.stop(); player.play() }
  }
  static func float(_ b: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
    guard let f = AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 1), let c = AVAudioConverter(from: b.format, to: f), let o = AVAudioPCMBuffer(pcmFormat: f, frameCapacity: AVAudioFrameCount(Double(b.frameLength) * 48000 / b.format.sampleRate) + 32) else { return nil }
    var given = false
    c.convert(to: o, error: nil) { _, s in if given { s.pointee = .noDataNow; return nil }; given = true; s.pointee = .haveData; return b }
    return o
  }

  // ---- tests feed a sound file in real time instead of the microphone ----
  func play(_ path: String) {
    DispatchQueue.global().async {
      guard let f = try? AVAudioFile(forReading: URL(fileURLWithPath: path)) else { return }
      while f.framePosition < f.length, let b = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: 2048) {
        try? f.read(into: b); self.hear(b); usleep(UInt32(Double(b.frameLength) / f.processingFormat.sampleRate * 1e6))
      }
      guard let z = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: 2048) else { return }
      z.frameLength = 2048
      for _ in 0..<40 { self.hear(z); usleep(UInt32(2048 / f.processingFormat.sampleRate * 1e6)) }
    }
  }

  func run() async {
    let watch = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak self] _ in
      self?.q.async { guard let self, !self.closing else { return }; do { try self.open() } catch { fail("microphone", "The microphone was disconnected.") } }
    }
    await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
      DispatchQueue.global().async {
        while let l = readLine() {
          guard let d = l.data(using: .utf8), let m = try? JSONSerialization.jsonObject(with: d) as? [String: Any], let c = m["cmd"] as? String else { continue }
          self.q.async {
            switch c {
            case "say": self.say(m["id"] as? Int ?? 0, m["text"] as? String ?? "", m["file"] as? String)
            case "hush": self.hush()
            case "mute": self.muted = m["on"] as? Bool ?? false; if self.muted { self.next()?.drop() }
            case "voice": self.voice = Self.bestVoice(m["voice"] as? String); if let r = m["rate"] as? Double { self.rate = AVSpeechUtteranceDefaultSpeechRate * Float(r) }
            case "hear" where self.test: self.play(m["file"] as? String ?? "")
            default: break
            }
          }
        }
        done.resume()
      }
    }
    NotificationCenter.default.removeObserver(watch)
    q.sync { closing = true; hush() }
    if !test { engine.inputNode.removeTap(onBus: 0); engine.stop() }
    now?.drop(); spare?.drop()
    try? await Task.sleep(nanoseconds: 200_000_000)
  }
}
