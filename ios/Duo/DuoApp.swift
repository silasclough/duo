import SwiftUI

@main struct DuoApp: App {
    @State private var duo = Duo()
    @Environment(\.scenePhase) private var scene

    var body: some Scene {
        WindowGroup {
            Group { if duo.mac == nil { PairView() } else { ChatsView() } }
                .font(.duo(16)).foregroundStyle(Color.words).tint(Color.words).environment(duo)
                .overlay(alignment: .top) { Toast() .environment(duo) }
                .onChange(of: scene, initial: true) { _, s in if s != .inactive { duo.setActive(s == .active) } }
        }
    }
}

/// A short message over everything, read out by VoiceOver.
private struct Toast: View {
    @Environment(Duo.self) private var duo
    var body: some View {
        if let t = duo.toast {
            Text(t).font(.duo(15, .demi)).foregroundStyle(Color.shell).padding(.horizontal, 20).padding(.vertical, 12).background(Color.words, in: RoundedRectangle(cornerRadius: 22)).padding(.horizontal, 20).padding(.top, 6)
                .onTapGesture { duo.toast = nil }
                .task(id: t) { AccessibilityNotification.Announcement(t).post(); try? await Task.sleep(for: .seconds(5)); if !Task.isCancelled, duo.toast == t { duo.toast = nil } }
        }
    }
}
