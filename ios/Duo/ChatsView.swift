import SwiftUI

struct ChatsView: View {
    @Environment(Duo.self) private var duo
    @State private var path: [String] = []
    @State private var usage = false
    @State private var forgetting = false
    @State private var all: Set<String> = []
    @State private var making: String?
    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    Text("Chats").font(.duo(34, .bold, .largeTitle)).accessibilityAddTraits(.isHeader).padding(.horizontal, 14).padding(.bottom, 6)
                    if case .live = duo.phase {} else if duo.about != nil { Trouble().padding(.bottom, 14) }
                    if let a = duo.about {
                        if a.projects.isEmpty { empty("No projects yet", "Add a project folder in Duo on your Mac. Its chats show up here.") }
                        ForEach(a.projects) { project($0) }
                    } else { Trouble(full: true) }
                }.padding(.horizontal, 12).padding(.bottom, 30)
            }
            .background(Color.shell).navigationTitle("Chats").navigationBarTitleDisplayMode(.inline).toolbarBackground(Color.shell, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .principal) { Color.clear.accessibilityHidden(true) } // the title is in the page, in Duo's own font
                ToolbarItem(placement: .topBarTrailing) {
                    if let c = duo.about?.combined, c.five_hour != nil || c.weekly != nil {
                        Button { usage = true } label: { Eclipse(used: max(c.five_hour?.used ?? 0, c.weekly?.used ?? 0), tint: nil, size: 24).padding(4) }.accessibilityLabel("Usage").accessibilityValue(c.five_hour.map { "5-hour, \(Int($0.used))% used" } ?? "")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Menu { Section(duo.mac?.name ?? "") { Button("Usage") { usage = true }; Button("Forget this Mac…", role: .destructive) { forgetting = true } } } label: { Image(systemName: "ellipsis").accessibilityLabel("More") }
                }
            }
            .navigationDestination(for: String.self) { ChatView(id: $0) }
            .sheet(isPresented: $usage) { UsageView() }
            .confirmationDialog("Forget \(duo.mac?.name ?? "this Mac")?", isPresented: $forgetting, titleVisibility: .visible) { Button("Forget this Mac", role: .destructive) { Task { await duo.forget() } } } message: { Text("This iPhone will not be able to control it until you pair again.") }
        }
        .onChange(of: path) { _, p in duo.show(p.last) }
        .onChange(of: duo.open == nil) { _, gone in if gone, !path.isEmpty { path = [] } } // deleted on the Mac
        .onChange(of: duo.phase) { _, p in if p == .removed || p == .wrongMac { path = [] } }
        .sensoryFeedback(.warning, trigger: duo.chats.values.reduce(0) { $0 + $1.asks }) { $1 > $0 }
    }
    @ViewBuilder private func project(_ p: Project) -> some View {
        let list = duo.chats(in: p.id), short = all.contains(p.id) ? list : Array(list.prefix(6))
        HStack {
            Text(p.name).font(.duo(18, .bold, .headline)).accessibilityAddTraits(.isHeader)
            Spacer()
            Button { making = p.id; Task { if let id = await duo.newChat(in: p.id) { path = [id] }; making = nil } } label: { Group { if making == p.id { ProgressView() } else { Image(systemName: "plus").font(.system(size: 17, weight: .semibold)) } }.frame(width: 44, height: 44) }
                .buttonStyle(Quiet()).disabled(making != nil || duo.phase != .live).accessibilityLabel("New chat in \(p.name)")
        }.padding(.leading, 14).padding(.top, 10)
        if list.isEmpty { Text("No chats yet").foregroundStyle(Color.dim).padding(.horizontal, 14).padding(.bottom, 8) }
        ForEach(short) { c in Button { path = [c.id] } label: { Row(chat: c) }.buttonStyle(Quiet()) }
        if list.count > short.count { Button("Show all \(list.count)") { all.insert(p.id) }.font(.duo(15, .demi)).foregroundStyle(Color.dim).frame(minHeight: 44).padding(.leading, 14).buttonStyle(Quiet()) }
    }
    private func empty(_ t: String, _ s: String) -> some View { VStack(alignment: .leading, spacing: 8) { Text(t).font(.duo(22, .bold, .title2)); Text(s).foregroundStyle(Color.dim) }.padding(14) }
}

private struct Row: View {
    var chat: Chat
    @Environment(\.dynamicTypeSize) private var type
    var body: some View {
        let look = Look(chat.tint), needs = chat.asks > 0
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Dot(tint: chat.tint, busy: chat.working && !needs, under: .shell, size: 17).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 2 }
            VStack(alignment: .leading, spacing: 2) {
                Text(chat.title).font(.duo(17, chat.working || needs ? .bold : .demi)).lineLimit(type.isAccessibilitySize ? 4 : 2).multilineTextAlignment(.leading)
                Text(needs ? "Needs your answer" : chat.working ? "Working" : ago(chat.updatedAt)).font(.duo(14, needs ? .bold : .medium, .subheadline)).foregroundStyle(needs ? Color.words : .dim)
            }
            Spacer(minLength: 0)
            if needs { Text("Answer").font(.duo(14, .bold, .subheadline)).foregroundStyle(look.on).padding(.horizontal, 14).padding(.vertical, 7).background(look.who, in: Capsule()) }
        }
        .padding(.horizontal, 14).padding(.vertical, 11).frame(maxWidth: .infinity, minHeight: 56, alignment: .leading)
        .background(needs ? look.ground : .clear, in: RoundedRectangle(cornerRadius: 24)).padding(.vertical, needs ? 3 : 0).accessibilityElement(children: .combine)
    }
}

/// What is wrong with the connection, and what to do about it.
struct Trouble: View {
    var full = false
    @Environment(Duo.self) private var duo
    var body: some View {
        let mac = duo.mac?.name ?? "your Mac"
        switch duo.phase {
        case .live: EmptyView()
        case .connecting:
            if full { HStack(spacing: 12) { ProgressView(); Text("Connecting to \(mac)…").foregroundStyle(Color.dim) }.padding(14) } else { bar("Connecting…") }
        case .lost:
            if full { page("Can’t reach \(mac)", ["Is the Mac awake, with Duo open on it?", "Is Tailscale on, there and on this iPhone?", "Does this iPhone have a connection?"]) { Button("Try again") { duo.retry() }.buttonStyle(Primary()) } note: { "It also keeps trying by itself." } } else { bar("Can’t reach \(mac). Showing what was here last. Trying again…") }
        case .refused(let why): page("\(mac) said no", [why]) { Button("Try again") { duo.retry() }.buttonStyle(Primary()) } note: { nil }
        case .removed: page("This iPhone was removed", ["Someone removed it in Duo’s settings on \(mac). Pair again to keep using it."]) { Button("Pair again") { Task { await duo.forget() } }.buttonStyle(Primary()) } note: { nil }
        case .wrongMac: page("That is not \(mac)", ["Something else answered at its address, so this iPhone sent nothing. If you moved Duo to a new Mac or erased its data, pair again."]) { HStack { Button("Try again") { duo.retry() }.buttonStyle(Primary()); Button("Pair again") { Task { await duo.forget() } }.buttonStyle(Outline()) } } note: { nil }
        }
    }
    private func bar(_ s: String) -> some View {
        HStack(spacing: 10) { ProgressView(); Text(s).font(.duo(15, .demi)) }.padding(.horizontal, 16).padding(.vertical, 12).frame(maxWidth: .infinity, alignment: .leading).background(Color.tile, in: RoundedRectangle(cornerRadius: 22)).accessibilityElement(children: .combine)
    }
    private func page<B: View>(_ t: String, _ lines: [String], @ViewBuilder _ b: () -> B, note: () -> String?) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(t).font(.duo(24, .bold, .title2)).accessibilityAddTraits(.isHeader)
            ForEach(lines, id: \.self) { Text($0) }
            b().padding(.top, 6)
            if let n = note() { Text(n).font(.duo(14, .medium, .footnote)).foregroundStyle(Color.dim) }
        }.padding(14).frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct UsageView: View {
    @Environment(Duo.self) private var duo
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 4) {
                    if let a = duo.about {
                        if a.combined.five_hour != nil || a.combined.weekly != nil {
                            VStack(alignment: .leading, spacing: 14) {
                                Text("All plans").font(.duo(18, .bold, .headline)).accessibilityAddTraits(.isHeader)
                                meters([("5-hour", a.combined.five_hour), ("Weekly", a.combined.weekly)].compactMap { n, m in m.map { Meter(label: n, used: $0.used, resetsAt: $0.resetsAt) } }, nil)
                                Text("An estimate, weighted by plan size.").font(.duo(14, .medium, .footnote)).foregroundStyle(Color.dim)
                            }.padding(18)
                        }
                        ForEach(Array(a.accounts.enumerated()), id: \.element.id) { i, x in account(x, i == 0, i == a.accounts.count - 1) }
                    }
                }.padding(12)
            }.background(Color.shell).navigationTitle("Usage").navigationBarTitleDisplayMode(.inline).toolbar { ToolbarItem(placement: .principal) { Text("Usage").font(.duo(17, .bold)) }; ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() }.font(.duo(17, .bold)) } }
        }
    }
    private func account(_ a: Account, _ first: Bool, _ last: Bool) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 10) {
                Dot(tint: a.tint, under: .clear, size: 17)
                Text(a.name).font(.duo(18, .bold, .headline))
                Spacer()
                if let s = state(a) { Text(s).font(.duo(14, .demi, .subheadline)).foregroundStyle(Color.dim).multilineTextAlignment(.trailing) }
            }.accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
            if a.provider == "local" { Text("No usage limit").foregroundStyle(Color.dim) } else if a.windows.isEmpty { Text("Usage not available yet").foregroundStyle(Color.dim) } else { meters(a.windows, a.tint) }
        }.padding(18).frame(maxWidth: .infinity, alignment: .leading)
            .background(Look(a.tint).ground, in: UnevenRoundedRectangle(topLeadingRadius: first ? 28 : 0, bottomLeadingRadius: last ? 28 : 0, bottomTrailingRadius: last ? 28 : 0, topTrailingRadius: first ? 28 : 0)).opacity(a.on ? 1 : 0.6)
    }
    private func state(_ a: Account) -> String? {
        if !a.signedIn { return a.provider == "local" ? "Not running" : "Signed out" }; if !a.on { return "Turned off" }
        return a.backAt.map { "Out, back \(when($0))" }
    }
    private func meters(_ m: [Meter], _ t: Tint?) -> some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), alignment: .topLeading)], alignment: .leading, spacing: 14) {
            ForEach(m, id: \.self) { w in
                HStack(alignment: .top, spacing: 12) {
                    Eclipse(used: w.used, tint: t).padding(.top, 3)
                    VStack(alignment: .leading, spacing: 0) {
                        Text("\(Int(w.used))%").font(.duo(22, .bold, .title2)).monospacedDigit().foregroundStyle(w.used >= 95 ? Color.bad : .words) + Text(" used").font(.duo(14, .demi, .subheadline))
                        Text(w.label ?? "").font(.duo(14, .medium, .subheadline))
                        if let r = w.resetsAt, w.used > 0 { Text("Resets \(when(r))").font(.duo(13, .medium, .footnote)).foregroundStyle(Color.dim) }
                    }
                }.accessibilityElement(children: .combine)
            }
        }
    }
}
