import AVFoundation
import SwiftUI
import UIKit

struct PairView: View {
    @Environment(Duo.self) private var duo
    @State private var scanning = false
    @State private var typing = false
    @State private var busy = false
    @State private var problem: String?
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                Discs(together: busy).frame(maxWidth: .infinity).frame(height: 190).padding(.top, 30)
                Text("Your Mac’s Duo, on your iPhone").font(.duo(30, .bold, .largeTitle)).accessibilityAddTraits(.isHeader)
                VStack(alignment: .leading, spacing: 12) {
                    step("1", "Turn on Tailscale on this iPhone and on your Mac.")
                    step("2", "On the Mac, open Duo’s settings, turn on **Phone remote** and choose **Show code**.")
                    step("3", "Scan the code here.")
                }
                if let problem { Text(problem).font(.duo(15, .demi)).padding(14).frame(maxWidth: .infinity, alignment: .leading).background(Color.removed) }
                VStack(spacing: 10) {
                    Button { problem = nil; scanning = true } label: { Text(busy ? "Pairing…" : "Scan code").frame(maxWidth: .infinity) }.buttonStyle(Primary())
                    Button { problem = nil; typing = true } label: { Text("Paste a code instead").frame(maxWidth: .infinity) }.buttonStyle(Outline())
                }.disabled(busy)
                Text("Your Claude and ChatGPT sign-ins stay on the Mac. This iPhone only gets a key to that Mac, which you can take back there at any time.").font(.duo(14, .medium, .footnote)).foregroundStyle(Color.dim)
            }.padding(24).frame(maxWidth: 520)
        }.frame(maxWidth: .infinity).background(Color.shell)
            .sheet(isPresented: $scanning) { ScanSheet { pair($0) } }
            .sheet(isPresented: $typing) { PasteSheet { pair($0) } }
    }
    private func step(_ n: String, _ s: LocalizedStringKey) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) { Text(n).font(.duo(17, .bold)).foregroundStyle(Look(Tint(provider: "claude", shade: 1)).who); Text(s) }.accessibilityElement(children: .combine)
    }
    private func pair(_ text: String) {
        guard let code = PairCode(text) else { problem = "That is not a pairing code from Duo. Copy the whole code, or show a new one on the Mac."; return }
        busy = true
        Task {
            defer { busy = false }
            do { try await duo.pair(code, phone: UIDevice.current.name) } catch LinkError.refused(let why) { problem = why } catch LinkError.wrongMac { problem = "What answered is not the Mac that made this code, so nothing was paired. Show a new code on the Mac and try again." } catch { problem = "Your Mac did not answer. Check that it is awake and that Tailscale is on, both there and on this iPhone." }
        }
    }
}

/// The app icon's two discs. They meet when a Mac and a phone do.
struct Discs: View {
    var together = false
    @Environment(\.accessibilityReduceMotion) private var still
    var body: some View {
        GeometryReader { g in
            let r = g.size.height / 2, x = together ? r * 0.35 : r * 0.54
            let one = Look(Tint(provider: "claude", shade: 1)).who, two = Look(Tint(provider: "codex", shade: 1)).who
            ZStack { Circle().fill(one).offset(x: -x); Circle().fill(two).offset(x: x); Circle().fill(Color(red: 0.92, green: 0.88, blue: 0.78)).offset(x: x).mask(Circle().offset(x: -x)) }
                .frame(width: 2 * r, height: 2 * r).position(x: g.size.width / 2, y: r).animation(still ? nil : .easeInOut(duration: 0.8), value: together)
        }.accessibilityHidden(true)
    }
}

private struct PasteSheet: View {
    var done: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Paste the code").font(.duo(22, .bold, .title2)).accessibilityAddTraits(.isHeader)
            Text("On the Mac, choose **Copy code** under the pairing code, then send it to yourself or use the shared clipboard. It works once, for two minutes.").foregroundStyle(Color.dim)
            TextField("duo://pair?…", text: $text, axis: .vertical).font(.code).lineLimit(3...5).autocorrectionDisabled().textInputAutocapitalization(.never).padding(14).background(Color.press, in: RoundedRectangle(cornerRadius: 18)).accessibilityLabel("Pairing code")
            HStack(spacing: 10) {
                PasteButton(payloadType: String.self) { s in Task { @MainActor in text = s.first ?? "" } }.buttonBorderShape(.capsule).tint(Color(white: 0.3))
                Spacer()
                Button("Pair") { dismiss(); done(text) }.buttonStyle(Primary()).disabled(text.isEmpty)
            }
            Spacer(minLength: 0)
        }.padding(24).background(Color.tile).presentationDetents([.medium, .large])
    }
}

private struct ScanSheet: View {
    var done: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var allowed: Bool?
    @State private var wrong = false
    private let camera = AVCaptureDevice.default(for: .video)
    var body: some View {
        ZStack(alignment: .bottom) {
            Color.black.ignoresSafeArea()
            if camera == nil { note("This device has no camera Duo can use. Paste the code instead.") } else if allowed == true {
                Scanner { s in if PairCode(s) != nil { dismiss(); done(s) } else { wrong = true } }.ignoresSafeArea()
                note(wrong ? "That is a different kind of code. Point at the one in Duo on your Mac." : "Point at the code in Duo on your Mac.")
            } else if allowed == false {
                VStack(spacing: 14) { note("Duo may not use the camera. Turn it on in Settings, or paste the code instead."); Button("Open Settings") { if let u = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(u) } }.buttonStyle(Primary()).padding(.bottom, 40) }
            }
        }
        .overlay(alignment: .topTrailing) { Button("Cancel") { dismiss() }.font(.duo(17, .bold)).foregroundStyle(.white).padding(20) }
        .task { allowed = await AVCaptureDevice.requestAccess(for: .video) }
    }
    private func note(_ s: String) -> some View { Text(s).font(.duo(17, .demi)).foregroundStyle(.white).multilineTextAlignment(.center).padding(18).background(.black.opacity(0.7), in: RoundedRectangle(cornerRadius: 22)).padding(28) }
}

private struct Scanner: UIViewRepresentable {
    var found: (String) -> Void
    final class Preview: UIView, AVCaptureMetadataOutputObjectsDelegate {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        let session = AVCaptureSession(); var found: ((String) -> Void)?; private var last = ""
        func begin() {
            guard let c = AVCaptureDevice.default(for: .video), let i = try? AVCaptureDeviceInput(device: c), session.canAddInput(i) else { return }
            let o = AVCaptureMetadataOutput(); session.addInput(i); guard session.canAddOutput(o) else { return }; session.addOutput(o)
            o.setMetadataObjectsDelegate(self, queue: .main); o.metadataObjectTypes = [.qr]
            let l = layer as! AVCaptureVideoPreviewLayer; l.session = session; l.videoGravity = .resizeAspectFill
            let s = session; DispatchQueue.global().async { s.startRunning() }
        }
        func metadataOutput(_: AVCaptureMetadataOutput, didOutput m: [AVMetadataObject], from _: AVCaptureConnection) {
            guard let s = (m.first as? AVMetadataMachineReadableCodeObject)?.stringValue, s != last else { return }; last = s; found?(s)
        }
    }
    func makeUIView(context: Context) -> Preview { let v = Preview(); v.found = found; v.begin(); return v }
    func updateUIView(_ v: Preview, context: Context) { v.found = found }
    static func dismantleUIView(_ v: Preview, coordinator: ()) { let s = v.session; DispatchQueue.global().async { s.stopRunning() } }
}
