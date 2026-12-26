// Duo's dictation helper. Listens to the microphone (or a sound file, for tests) and prints what it
// hears as JSON lines. Speech is recognised on this Mac by Apple's Speech framework; nothing is sent
// anywhere and no recording is kept. Closing its input ends the dictation.
import AVFoundation
import Foundation
import Speech

func out(_ o: [String: Any]) {
  guard var d = try? JSONSerialization.data(withJSONObject: o) else { return }
  d.append(10)
  FileHandle.standardOutput.write(d)
}
func fail(_ code: String, _ message: String) -> Never { out(["type": "error", "code": code, "message": message]); exit(1) }

// Turns whatever the microphone delivers into the format the recogniser wants.
final class Feeder: @unchecked Sendable {
  let to: AVAudioFormat
  let sink: AsyncStream<AnalyzerInput>.Continuation
  var converter: AVAudioConverter?
  var lastLevel = Date.distantPast
  var file: AVAudioFile?
  var quiet = false // voice mode reports levels itself
  init(_ to: AVAudioFormat, _ sink: AsyncStream<AnalyzerInput>.Continuation) { self.to = to; self.sink = sink }
  func feed(_ b: AVAudioPCMBuffer) {
    if !quiet { level(b) }
    if converter == nil || converter!.inputFormat != b.format { converter = AVAudioConverter(from: b.format, to: to); converter?.primeMethod = .none }
    guard let c = converter, let o = AVAudioPCMBuffer(pcmFormat: to, frameCapacity: AVAudioFrameCount(Double(b.frameLength) * to.sampleRate / b.format.sampleRate) + 64) else { return }
    var given = false
    var err: NSError?
    c.convert(to: o, error: &err) { _, s in
      if given { s.pointee = .noDataNow; return nil }
      given = true; s.pointee = .haveData; return b
    }
    if err == nil, o.frameLength > 0 { try? file?.write(from: o); sink.yield(AnalyzerInput(buffer: o)) }
  }
  func level(_ b: AVAudioPCMBuffer) {
    guard Date().timeIntervalSince(lastLevel) > 0.03, let p = b.floatChannelData?[0], b.frameLength > 0 else { return }
    lastLevel = Date()
    func loud(_ from: Int, _ to: Int) -> Double {
      var sum: Float = 0
      for i in from..<to { sum += p[i] * p[i] }
      return Double(max(0, min(1, (20 * log10(max(sqrt(sum / Float(max(1, to - from))), 0.00001)) + 55) / 45)))
    }
    // The microphone hands over about a tenth of a second at a time: cut it finer for the waveform.
    let n = Int(b.frameLength), parts = max(1, min(8, Int(Double(n) / b.format.sampleRate / 0.025)))
    out(["type": "level", "level": loud(0, n), "bars": (0..<parts).map { loud(n * $0 / parts, n * ($0 + 1) / parts) }])
  }
}

@main struct Dictate {
  static func main() async {
    let args = CommandLine.arguments
    if args.contains("--voices") { VoiceMode.voices(); return }
    let env = ProcessInfo.processInfo.environment
    func option(_ n: String) -> String? { args.firstIndex(of: n).flatMap { $0 + 1 < args.count ? args[$0 + 1] : nil } }
    guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: option("--locale") ?? Locale.current.identifier)) else {
      fail("language", "This Mac cannot dictate in your language yet.")
    }
    let words = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults], attributeOptions: [])
    do {
      if let need = try await AssetInventory.assetInstallationRequest(supporting: [words]) {
        out(["type": "status", "text": "Getting this Mac’s speech model. This happens once."])
        try await need.downloadAndInstall()
      }
    } catch { fail("model", "The speech model could not be installed: \(error.localizedDescription)") }
    if let dir = option("--voice-mode") {
      let test = args.contains("--test")
      if !test { guard await AVCaptureDevice.requestAccess(for: .audio) else { fail("permission", "Duo is not allowed to use the microphone.") } }
      let v = VoiceMode(locale: locale, hints: (env["DUO_WORDS"] ?? "").split(separator: "\n").map(String.init), dir: dir, test: test)
      do { try await v.start(voice: option("--speaker"), rate: Float(option("--rate") ?? "1") ?? 1) } catch { fail("voice", "Voice mode could not start: \(error.localizedDescription)") }
      await v.run()
      return
    }
    guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [words]) else { fail("model", "The speech model is not ready. Try again in a moment.") }

    let analyzer = SpeechAnalyzer(modules: [words])
    let hints = (env["DUO_WORDS"] ?? "").split(separator: "\n").map(String.init)
    if !hints.isEmpty { let c = AnalysisContext(); c.contextualStrings[.general] = hints; try? await analyzer.setContext(c) }
    let (input, sink) = AsyncStream<AnalyzerInput>.makeStream()
    let feeder = Feeder(format, sink)
    // A second model checks the words afterwards; Duo deletes this file as soon as that is done.
    if let p = option("--save") { feeder.file = try? AVAudioFile(forWriting: URL(fileURLWithPath: p), settings: format.settings, commonFormat: format.commonFormat, interleaved: format.isInterleaved) }

    let results = Task {
      do {
        for try await r in words.results { out(["type": r.isFinal ? "final" : "partial", "text": String(r.text.characters)]) }
      } catch { fail("speech", "Dictation stopped: \(error.localizedDescription)") }
    }
    do { try await analyzer.start(inputSequence: input) } catch { fail("speech", "Dictation could not start: \(error.localizedDescription)") }

    let engine = AVAudioEngine()
    if let path = option("--file") {
      do {
        let f = try AVAudioFile(forReading: URL(fileURLWithPath: path))
        out(["type": "ready"])
        while f.framePosition < f.length, let b = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: 4096) { try f.read(into: b); feeder.feed(b) }
      } catch { fail("file", error.localizedDescription) }
    } else {
      guard await AVCaptureDevice.requestAccess(for: .audio) else { fail("permission", "Duo is not allowed to use the microphone.") }
      @Sendable func listen() throws {
        let f = engine.inputNode.outputFormat(forBus: 0)
        guard f.sampleRate > 0, f.channelCount > 0 else { throw NSError(domain: "Duo", code: 1, userInfo: [NSLocalizedDescriptionKey: "No microphone was found."]) }
        engine.inputNode.removeTap(onBus: 0)
        engine.inputNode.installTap(onBus: 0, bufferSize: 2048, format: f) { b, _ in feeder.feed(b) }
        engine.prepare()
        try engine.start()
      }
      do { try listen() } catch { fail("microphone", "The microphone could not start: \(error.localizedDescription)") }
      // Headphones plugged in or taken out: carry on with the new microphone.
      let watch = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { _ in
        do { try listen() } catch { fail("microphone", "The microphone was disconnected.") }
      }
      out(["type": "ready"])
      await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
        DispatchQueue.global().async { while readLine() != nil {}; done.resume() }
      }
      NotificationCenter.default.removeObserver(watch)
      engine.inputNode.removeTap(onBus: 0)
      engine.stop()
    }
    feeder.file = nil
    sink.finish()
    do { try await analyzer.finalizeAndFinishThroughEndOfInput() } catch { fail("speech", "The last words could not be finished: \(error.localizedDescription)") }
    await results.value
    out(["type": "done"])
  }
}
