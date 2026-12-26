import SwiftUI

struct ChatView: View {
    var id: String
    @Environment(Duo.self) private var duo
    var body: some View {
        let chat = duo.chats[id], open = duo.open?.id == id ? duo.open : nil
        let turns = open.map { Turn.make($0.entries, $0.partial, start: chat?.tint, tint: duo.tint) } ?? []
        let look = Look(turns.last?.tint ?? chat?.tint)
        ScrollView {
            LazyVStack(spacing: 0) {
                if let open, open.loaded {
                    if open.more { Button(open.loadingOlder ? "Loading…" : "Show earlier messages") { Task { await duo.older() } }.buttonStyle(Outline()).padding(16).disabled(open.loadingOlder) }
                    ForEach(turns) { TurnView(turn: $0) }
                    if turns.isEmpty { Text("What should we work on?").font(.duo(26, .bold, .title)).multilineTextAlignment(.center).padding(30).padding(.top, 80) }
                } else if duo.phase == .live || duo.phase == .connecting { ProgressView().padding(60) } else { Trouble(full: true).padding(12) }
                VStack(spacing: 10) { ForEach(duo.outbox[id] ?? []) { Unsent(m: $0, chat: id) } }.padding(.horizontal, 18).padding(.bottom, 10)
            }
        }
        .defaultScrollAnchor(.bottom).defaultScrollAnchor(.top, for: .alignment).scrollDismissesKeyboard(.interactively)
        .background(look.ground).environment(\.look, look)
        .safeAreaInset(edge: .bottom, spacing: 0) { Dock(id: id, live: open?.live, ready: open?.loaded == true).environment(\.look, look) }
        .toolbar { ToolbarItem(placement: .principal) { VStack(spacing: 0) { Text(chat?.title ?? "Chat").font(.duo(16, .bold)).lineLimit(1); if let s = [chat?.account, chat?.model].compactMap({ $0 }).nonEmpty { Text(s.joined(separator: " · ")).font(.duo(12, .medium, .caption)).foregroundStyle(Color.dim).lineLimit(1) } }.dynamicTypeSize(...DynamicTypeSize.xxLarge).accessibilityElement(children: .combine) } }
        .navigationBarTitleDisplayMode(.inline).toolbarBackground(look.ground, for: .navigationBar)
    }
}
private extension Array { var nonEmpty: Self? { isEmpty ? nil : self } }

private struct Unsent: View {
    var m: Outgoing
    var chat: String
    @Environment(Duo.self) private var duo
    var body: some View {
        VStack(alignment: .trailing, spacing: 4) {
            Said(text: m.text).opacity(0.65)
            HStack(spacing: 14) {
                switch m.state {
                case .sending: Text("Sending…")
                case .waiting: Text("Waiting for your Mac. It sends by itself."); Button("Cancel") { take() }.fontWeight(.bold)
                case .failed(let why): Text(why); Button("Edit") { take() }.fontWeight(.bold)
                }
            }.font(.duo(14, .medium, .subheadline)).foregroundStyle(Color.dim)
        }
    }
    private func take() { duo.drafts[chat] = [duo.drafts[chat] ?? "", m.text].filter { !$0.isEmpty }.joined(separator: "\n\n"); duo.discard(m.id, chat) }
}

/// Everything under the messages: what is going on, questions, and the box to write in.
private struct Dock: View {
    var id: String
    var live: Live?
    var ready: Bool
    @Environment(Duo.self) private var duo
    @Environment(\.look) private var look
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if ready, duo.phase != .live { HStack(spacing: 8) { ProgressView().controlSize(.small); Text(duo.phase == .lost ? "Can’t reach your Mac. Trying again…" : "Connecting…") }.font(.duo(14, .demi, .subheadline)).padding(.horizontal, 8).accessibilityElement(children: .combine) } else if let live, live.working, live.asks.isEmpty {
                HStack(spacing: 9) { Dot(tint: duo.chats[id]?.tint, busy: true, under: look.ground, size: 14); Text(live.status.isEmpty ? "Working…" : live.status).lineLimit(2) }.font(.duo(14, .demi, .subheadline)).foregroundStyle(Color.dim).padding(.horizontal, 8).accessibilityElement(children: .combine)
            }
            if let live {
                ForEach(Array(live.queue.enumerated()), id: \.offset) { _, q in Text("**Next:** \(q)").font(.duo(14, .medium, .subheadline)).foregroundStyle(Color.dim).lineLimit(2).padding(.horizontal, 8) }
                if let a = live.asks.first { AskCard(ask: a, more: live.asks.count - 1).id(a.id) }
            }
            if live?.asks.isEmpty != false { Composer(id: id, working: live?.working == true, ready: ready).equatable() }
        }.padding(.horizontal, 12).padding(.top, 8).padding(.bottom, 8).frame(maxWidth: .infinity, alignment: .leading).background(look.ground)
    }
}

/// Keeps its own text and only redraws for its own reasons: a reply streaming in next to it must not disturb typing.
private struct Composer: View, Equatable {
    var id: String
    var working: Bool
    var ready: Bool
    @Environment(Duo.self) private var duo
    @Environment(\.look) private var look
    @FocusState private var typing: Bool
    @State private var text = ""
    @State private var stopping = false
    @State private var sent: String?
    nonisolated static func == (a: Composer, b: Composer) -> Bool { a.id == b.id && a.working == b.working && a.ready == b.ready }
    var body: some View {
        let empty = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        HStack(alignment: .bottom, spacing: 8) {
            TextField(working ? "Send something next" : "Message", text: $text, axis: .vertical).lineLimit(1...6).focused($typing).padding(.leading, 18).padding(.vertical, 12).accessibilityLabel("Message")
            if working { round("stop.fill", "Stop", filled: empty) { stopping = true; Task { await duo.stop(id); stopping = false } }.disabled(stopping) }
            if !working || !empty { round("arrow.up", "Send", filled: true) { let t = text; sent = t; text = ""; duo.send(t, to: id); Task { try? await Task.sleep(for: .seconds(0.6)); sent = nil } }.disabled(empty || !ready) }
        }.padding(.trailing, 5).padding(.vertical, 4).background(look.lift, in: RoundedRectangle(cornerRadius: 26)).overlay(RoundedRectangle(cornerRadius: 26).strokeBorder(typing ? look.who : .clear, lineWidth: 2))
            // iOS can put the words back right after they were sent, to finish an autocorrection. Take them out again.
            .onChange(of: text) { _, t in if let s = sent, t.hasPrefix(s) { text = String(t.dropFirst(s.count)) } }
            // Text handed back (a stopped queue, "Edit") joins what is already here; leaving the chat keeps it.
            .onChange(of: duo.drafts[id], initial: true) { _, d in if let d { duo.drafts[id] = nil; text = [text, d].filter { !$0.isEmpty }.joined(separator: "\n\n") } }
            .onDisappear { if !text.isEmpty { duo.drafts[id] = text } }
    }
    private func round(_ icon: String, _ label: String, filled: Bool, _ go: @escaping () -> Void) -> some View {
        Button(action: go) { Image(systemName: icon).font(.system(size: 17, weight: .bold)).foregroundStyle(filled ? look.on : .words).frame(width: 40, height: 40).background(filled ? look.who : .press, in: Circle()).frame(width: 44, height: 44) }.buttonStyle(Quiet(fades: true)).accessibilityLabel(label)
    }
}

