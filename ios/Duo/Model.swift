import Foundation
import Network
import Observation

// ---- what the Mac sends ----
struct Tint: Codable, Hashable { var provider: String; var shade: Int }
struct Project: Decodable, Identifiable, Hashable { var id: String; var name: String }
struct Chat: Decodable, Identifiable, Hashable {
    var id: String
    var project: String
    var title: String
    var updatedAt: Double
    var working: Bool
    var asks: Int
    var account: String?
    var model: String?
    var tint: Tint?
}
struct Meter: Decodable, Hashable { var label: String?; var used: Double; var resetsAt: Double? }
struct Account: Decodable, Identifiable, Hashable {
    var id: String
    var name: String
    var provider: String
    var shade: Int
    var plan: String?
    var on: Bool
    var signedIn: Bool
    var backAt: Double?
    var windows: [Meter]
    var tint: Tint { Tint(provider: provider, shade: shade) }
}
struct Combined: Decodable, Hashable { var five_hour: Meter?; var weekly: Meter? }
struct About: Decodable { var mac: String; var projects: [Project]; var accounts: [Account]; var combined: Combined }
struct Entry: Decodable, Identifiable, Hashable {
    struct Step: Decodable, Hashable { var name: String; var title: String; var status: String }
    var id: String
    var type: String
    var text: String?
    var files: [String]?
    var streamId: String?
    var accountId: String?
    var provider: String?
    var cut: Bool?
    var from: String?
    var to: String?
    var fromId: String?
    var toId: String?
    var fromProvider: String?
    var model: String?
    var why: String?
    var name: String?
    var title: String?
    var detail: String?
    var diff: String?
    var output: String?
    var status: String?
    var pictures: Int?
    var account: String?
    var steps: [Step]?
    var isStep: Bool { type == "tool" || type == "thinking" }
}
struct Partial: Decodable, Identifiable, Hashable { var id: String; var kind: String; var text: String; var accountId: String?; var provider: String? }
struct Ask: Decodable, Identifiable, Hashable {
    struct Option: Decodable, Hashable { var label: String; var description: String }
    struct Question: Decodable, Hashable, Identifiable { var id: String; var question: String; var multi: Bool; var other: Bool; var secret: Bool; var options: [Option] }
    var id: String
    var type: String
    var from: String
    var name: String?
    var title: String?
    var detail: String?
    var diff: String?
    var reason: String?
    var canAlways: Bool?
    var plan: String?
    var tooLong: Bool?
    var questions: [Question]?
    var text: String?
    var to: String?
    var model: String?
    var note: String?
    var other: String?
}
struct Live: Decodable, Hashable { var working: Bool; var status: String; var queue: [String]; var asks: [Ask] }
private struct Page: Decodable { var cursor: String; var more: Bool; var entries: [Entry]; var partial: [Partial]; var live: Live }
private struct Rows: Decodable { var chats: [Chat]; var gone: [String] }
private struct Delta: Decodable { var id: String; var kind: String; var at: Int; var text: String; var accountId: String?; var provider: String? }
private struct Text: Decodable { var text: String }
struct Done: Decodable { var ok: Bool?; var gone: Bool?; var chat: String? }

/// The chat on screen.
@Observable @MainActor final class OpenChat {
    let id: String
    var cursor: String?
    var more = false
    var loaded = false
    var loadingOlder = false
    var entries: [Entry] = []
    var partial: [Partial] = []
    var live = Live(working: false, status: "", queue: [], asks: [])
    init(_ id: String) { self.id = id }

    func put(_ e: Entry) {
        if let s = e.streamId { partial.removeAll { $0.id == s } }
        if let i = entries.lastIndex(where: { $0.id == e.id }) { entries[i] = e } else { entries.append(e) }
    }
    /// `at` says where these words go, so words that arrive twice are never shown twice. False: some are missing.
    func add(id: String, kind: String, at: Int, text: String, accountId: String?, provider: String?) -> Bool {
        guard let i = partial.firstIndex(where: { $0.id == id }) else {
            guard at == 0 else { return false }
            partial.append(Partial(id: id, kind: kind, text: text, accountId: accountId, provider: provider)); return true
        }
        let have = partial[i].text.utf16.count // the Mac counts the same way
        if at > have { return false }
        if at == have { partial[i].text += text } else if at + text.utf16.count > have { partial[i].text += String(decoding: Array(text.utf16).dropFirst(have - at), as: UTF16.self) }
        return true
    }
}

/// A message on its way. Its id stays the same however often it is tried, so the Mac takes it only once.
struct Outgoing: Identifiable, Hashable { enum State: Hashable { case sending, waiting, failed(String) }; let id = UUID().uuidString; var text: String; var state = State.sending }

@Observable @MainActor final class Duo {
    enum Phase: Equatable { case connecting, live, lost, wrongMac, removed, refused(String) }
    private(set) var mac: Mac?
    private(set) var phase = Phase.connecting
    private(set) var about: About?
    private(set) var chats: [String: Chat] = [:]
    private(set) var open: OpenChat?
    var outbox: [String: [Outgoing]] = [:]
    var drafts: [String: String] = [:]
    var toast: String?

    private var link: Link?
    private var loop: Task<Void, Never>?
    private var active = false
    private let network = NWPathMonitor()

    init() {
        mac = Mac.load()
        if let mac { link = Link(mac) }
        // A new network (Wi-Fi to mobile, Tailscale on) is the best moment to try again.
        network.pathUpdateHandler = { [weak self] _ in Task { @MainActor in if let self, self.phase != .live { self.restart() } } }
        network.start(queue: .main)
    }

    // ---- pairing ----
    private struct Hello: Encodable { var secret: String; var name: String }
    private struct Welcome: Decodable { var token: String; var mac: String }
    func pair(_ code: PairCode, phone: String) async throws {
        let l = Link(host: code.host, port: code.port, pin: code.pin, token: nil); defer { l.close() }
        let w: Welcome = try await l.post("/v1/pair", Hello(secret: code.secret, name: phone))
        let m = Mac(host: code.host, port: code.port, pin: code.pin, token: w.token, name: w.mac)
        guard m.save() else { throw LinkError.refused("This iPhone could not save the pairing. Try again.") }
        clear(); mac = m; link = Link(m); restart()
    }
    func forget() async {
        if let link { let _: Done? = try? await link.post("/v1/unpair", [String: String]()) }
        Mac.forget(); clear(); mac = nil
    }
    /// Removed on the Mac, perhaps because this phone was lost: nothing from the Mac stays on screen.
    private func cutOff() { loop?.cancel(); about = nil; chats = [:]; open = nil; outbox = [:]; drafts = [:]; phase = .removed }
    private func clear() { loop?.cancel(); link?.close(); link = nil; about = nil; chats = [:]; open = nil; outbox = [:]; drafts = [:]; phase = .connecting }

    // ---- staying connected ----
    func setActive(_ on: Bool) { guard on != active else { return }; active = on; if on { restart() } else { loop?.cancel() } }
    func show(_ id: String?) { guard open?.id != id else { return }; open = id.map(OpenChat.init); restart() }
    func retry() { phase = .connecting; restart() }
    private func restart() {
        loop?.cancel()
        guard active, let link else { return }
        if phase != .live { phase = phase == .lost ? .lost : .connecting }
        loop = Task { await self.run(link) }
    }
    private func run(_ link: Link) async {
        var fails = 0
        while !Task.isCancelled {
            do {
                if let c = open, c.cursor == nil { try await load(c, link) }
                var first = true
                for try await e in link.events(chat: open?.id, after: open?.cursor) {
                    try Task.checkCancellation()
                    if e.name == "ready" { phase = .live; fails = 0; first = false; Task { await self.flush() } }
                    if try !apply(e, fresh: first) { break } // the chat has to be loaded again
                }
            } catch is CancellationError { return } catch LinkError.removed { if !Task.isCancelled { cutOff() }; return } catch LinkError.wrongMac { if !Task.isCancelled { phase = .wrongMac }; return } catch LinkError.refused(let why) {
                if Task.isCancelled { return }
                if let c = open, chats[c.id] == nil || !c.loaded { toast = why; open = nil; continue }
                phase = .refused(why); return
            } catch is DecodingError { if !Task.isCancelled { phase = .refused("Duo on your Mac and this app do not understand each other. Update both to the newest version.") }; return } catch {
                if Task.isCancelled { return }
                fails += 1; if fails > 1 || phase != .live { phase = .lost } else { phase = .connecting }
                try? await Task.sleep(for: .seconds(min(8, 0.4 * pow(2, Double(fails)))))
            }
        }
    }
    private func load(_ c: OpenChat, _ link: Link) async throws {
        let p: Page = try await link.get("/v1/chat", ["id": c.id])
        // Pages loaded further back stay, if they still join up with the newest one.
        if let f = p.entries.first, let i = c.entries.firstIndex(where: { $0.id == f.id }) { c.entries = c.entries[..<i] + p.entries } else { c.entries = p.entries; c.more = p.more }
        c.partial = p.partial; c.live = p.live; c.cursor = p.cursor; c.loaded = true
    }
    /// False: this chat's copy has a hole and must be loaded again.
    private func apply(_ e: Link.Event, fresh: Bool) throws -> Bool {
        let d = JSONDecoder()
        switch e.name {
        case "about": about = try d.decode(About.self, from: e.data)
        case "chats":
            let r = try d.decode(Rows.self, from: e.data)
            if fresh { chats = [:] } // the first one after connecting lists every chat
            for c in r.chats { chats[c.id] = c }
            for id in r.gone { chats[id] = nil }
        case "live": open?.live = try d.decode(Live.self, from: e.data)
        case "entry": open?.put(try d.decode(Entry.self, from: e.data))
        case "delta":
            let x = try d.decode(Delta.self, from: e.data)
            if let c = open, !c.add(id: x.id, kind: x.kind, at: x.at, text: x.text, accountId: x.accountId, provider: x.provider) { c.cursor = nil; return false }
        case "finished": open?.partial = []
        case "unsent": if let c = open { let t = try d.decode(Text.self, from: e.data).text; drafts[c.id] = [drafts[c.id] ?? "", t].filter { !$0.isEmpty }.joined(separator: "\n\n") }
        case "reload": if let c = open, c.loaded { c.cursor = nil; return false }
        default: break
        }
        if let id = e.id { open?.cursor = id }
        return true
    }
    func older() async {
        guard let c = open, let link, c.more, !c.loadingOlder, let first = c.entries.first else { return }
        c.loadingOlder = true; defer { c.loadingOlder = false }
        do { let p: Page = try await link.get("/v1/chat", ["id": c.id, "before": first.id]); c.entries = p.entries + c.entries; c.more = p.more } catch { say(error) }
    }

    // ---- doing things ----
    private struct Send: Encodable { var chat: String; var id: String; var text: String }
    private struct Answer: Encodable { var ask: String; var id: String; var decision: String; var answers: [String: [String]]? }
    private struct New: Encodable { var project: String; var id: String }
    private struct Which: Encodable { var chat: String }

    func send(_ text: String, to chat: String) { let m = Outgoing(text: text); outbox[chat, default: []].append(m); Task { await deliver(m.id, chat) } }
    func again(_ id: String, _ chat: String) { Task { await deliver(id, chat) } }
    func discard(_ id: String, _ chat: String) { outbox[chat]?.removeAll { $0.id == id } }
    private func mark(_ id: String, _ chat: String, _ s: Outgoing.State) { if let i = outbox[chat]?.firstIndex(where: { $0.id == id }) { outbox[chat]![i].state = s } }
    private func deliver(_ id: String, _ chat: String) async {
        guard let link, let m = outbox[chat]?.first(where: { $0.id == id }) else { return }
        mark(id, chat, .sending)
        do { let _: Done = try await link.post("/v1/send", Send(chat: chat, id: id, text: m.text)); discard(id, chat) } catch LinkError.refused(let why) { mark(id, chat, .failed(why)) } catch {
            mark(id, chat, .waiting); if phase == .live { restart() }
        }
    }
    /// Messages that were waiting for the Mac, in the order they were written.
    private func flush() async { for (chat, list) in outbox { for m in list where m.state == .waiting { await deliver(m.id, chat) } } }

    func stop(_ chat: String) async { await act { let _: Done = try await $0.post("/v1/stop", Which(chat: chat)) } }
    func answer(_ ask: Ask, _ decision: String, _ answers: [String: [String]]? = nil) async {
        await act {
            let r: Done = try await $0.post("/v1/answer", Answer(ask: ask.id, id: UUID().uuidString, decision: decision, answers: answers))
            if r.gone == true { self.toast = "This was already answered." }
            self.open?.live.asks.removeAll { $0.id == ask.id }
        }
    }
    private var making: [String: String] = [:] // project -> id, kept until it worked, so a retry makes one chat
    func newChat(in project: String) async -> String? {
        let id = making[project] ?? UUID().uuidString; making[project] = id; var made: String?
        await act { let r: Done = try await $0.post("/v1/new", New(project: project, id: id)); made = r.chat; self.making[project] = nil }
        return made
    }
    private func act(_ f: (Link) async throws -> Void) async { guard let link else { return }; do { try await f(link) } catch { say(error) } }
    private func say(_ e: Error) {
        switch e {
        case LinkError.refused(let why): toast = why
        case LinkError.removed: cutOff()
        case LinkError.wrongMac: phase = .wrongMac
        case is CancellationError: break
        default: toast = "Your Mac did not answer. Try again in a moment."; if phase == .live { restart() }
        }
    }

    // ---- looking things up ----
    func tint(_ id: String?, _ provider: String?) -> Tint? { about?.accounts.first { $0.id == id }?.tint ?? provider.map { Tint(provider: $0, shade: 1) } }
    func chats(in project: String) -> [Chat] { chats.values.filter { $0.project == project }.sorted { ($0.asks > 0 ? 1 : 0, $0.working ? 1 : 0, $0.updatedAt) > ($1.asks > 0 ? 1 : 0, $1.working ? 1 : 0, $1.updatedAt) } }
}
