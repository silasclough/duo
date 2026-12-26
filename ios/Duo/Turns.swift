import SwiftUI

/// The chat cut into turns, one per account, so the page can take the colour of whoever is answering.
struct Turn: Identifiable, Equatable {
    enum Item: Identifiable, Equatable {
        case entry(Entry), steps([Entry])
        var id: String { switch self { case .entry(let e): e.id; case .steps(let l): "steps-\(l[0].streamId ?? l[0].id)" } }
    }
    var id: String
    var who: String?
    var tint: Tint?
    var items: [Item] = []

    @MainActor static func make(_ entries: [Entry], _ partial: [Partial], start: Tint?, tint: (String?, String?) -> Tint?) -> [Turn] {
        var out: [Turn] = []
        // Words still being written look like the entry they will become.
        let all = entries + partial.map { p in Entry(id: "partial-\(p.id)", type: p.kind, text: p.text, streamId: p.id, accountId: p.accountId, provider: p.provider) }
        for e in all {
            if e.type == "switch" {
                if out.last?.who == nil, !out.isEmpty { out[out.count - 1].tint = tint(e.fromId, e.fromProvider) }
                out.append(Turn(id: e.id, who: e.toId, tint: tint(e.toId, e.provider)))
            } else if out.isEmpty { out.append(Turn(id: e.id, tint: start)) }
            if e.type == "assistant" || e.type == "thinking", let a = e.accountId {
                if out[out.count - 1].who == nil { out[out.count - 1].who = a; out[out.count - 1].tint = tint(a, e.provider) } else if out[out.count - 1].who != a { out.append(Turn(id: e.id, who: a, tint: tint(a, e.provider))) }
            }
            let n = out.count - 1
            if e.isStep, case .steps(let l)? = out[n].items.last { out[n].items[out[n].items.count - 1] = .steps(l + [e]) } else { out[n].items.append(e.isStep ? .steps([e]) : .entry(e)) }
        }
        return out
    }

    /// One line for steps taken one after another, worded like on the Mac: "Read 2 files, ran 1 command".
    static func sum(_ list: [Entry]) -> String {
        let kinds = ["Read": "read", "View image": "look", "Edit": "edit", "Write": "edit", "MultiEdit": "edit", "NotebookEdit": "edit", "Bash": "run", "Command": "run", "Grep": "search", "Glob": "search", "ToolSearch": "search", "WebSearch": "web", "Web search": "web", "WebFetch": "page"]
        let say = ["read": ("Read", "file"), "look": ("Viewed", "picture"), "edit": ("Edited", "file"), "run": ("Ran", "command"), "search": ("Searched", "time"), "web": ("Searched the web", "time"), "page": ("Opened", "web page"), "other": ("Used", "tool")]
        var order: [String] = [], by: [String: [String]] = [:]
        for e in list where e.type == "tool" { let k = kinds[e.name ?? ""] ?? "other"; if by[k] == nil { order.append(k) }; by[k, default: []].append(e.title ?? "") }
        let s = order.map { k -> String in let n = ["read", "edit", "look"].contains(k) ? Set(by[k]!).count : by[k]!.count; let (did, what) = say[k]!; return what == "time" && n == 1 ? did : "\(did) \(n) \(what)\(n == 1 ? "" : "s")" }.joined(separator: ", ")
        return s.isEmpty ? "Thinking" : s.prefix(1) + s.dropFirst().lowercased()
    }
}

struct TurnView: View {
    var turn: Turn
    var body: some View {
        let look = Look(turn.tint)
        VStack(alignment: .leading, spacing: 14) { ForEach(turn.items) { item($0) } }
            .padding(.horizontal, 18).padding(.vertical, 16).frame(maxWidth: .infinity, alignment: .leading).background(look.ground).environment(\.look, look)
    }
    @ViewBuilder private func item(_ i: Turn.Item) -> some View {
        switch i {
        case .steps(let l): Steps(list: l)
        case .entry(let e):
            switch e.type {
            case "user": Said(text: e.text ?? "", files: e.files ?? [])
            case "assistant": Markdown(text: e.text ?? "")
            case "switch": Handover(e: e, to: turn.tint)
            case "helper": Helper(e: e)
            case "error": Text(e.text ?? "").font(.duo(15, .demi)).padding(14).frame(maxWidth: .infinity, alignment: .leading).background(Color.removed).textSelection(.enabled)
            default: Text(e.text ?? "").font(.duo(14, .medium, .subheadline)).foregroundStyle(Color.dim).multilineTextAlignment(.center).frame(maxWidth: .infinity)
            }
        }
    }
}

struct Said: View {
    var text: String
    var files: [String] = []
    @Environment(\.look) private var look
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !text.isEmpty { Text(text).textSelection(.enabled) }
            ForEach(files, id: \.self) { Label($0, systemImage: "paperclip").font(.duo(14, .medium, .subheadline)).foregroundStyle(Color.dim) }
        }.padding(.horizontal, 18).padding(.vertical, 11).background(look.lift, in: RoundedRectangle(cornerRadius: 22)).padding(.leading, 44).frame(maxWidth: .infinity, alignment: .trailing)
            .accessibilityElement(children: .combine).accessibilityLabel("You said: \(text)\(files.isEmpty ? "" : ", with \(files.joined(separator: ", "))")")
    }
}

/// One account hands over to the next: the two discs meet.
private struct Handover: View {
    var e: Entry
    var to: Tint?
    @Environment(Duo.self) private var duo
    var body: some View {
        let a = Look(duo.tint(e.fromId, e.fromProvider)), b = Look(to)
        HStack(spacing: 14) {
            ZStack {
                if e.why == "limit" { Circle().strokeBorder(a.who, lineWidth: 1.75).offset(x: -11) } else { Circle().fill(a.who).offset(x: -11) }
                Circle().fill(b.who).offset(x: 11)
                Circle().fill(Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.92, green: 0.88, blue: 0.78, alpha: 1) : UIColor(red: 0.29, green: 0.29, blue: 0.17, alpha: 1) })).offset(x: 11).mask(Circle().offset(x: -11))
            }.frame(width: 42, height: 42).padding(.horizontal, 11).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 0) {
                Text(e.why == "limit" ? "\(e.from ?? "") ran out. Now on" : e.why == "back" ? "Back to" : "Now on").font(.duo(15))
                Text(e.to ?? "").font(.duo(18, .bold, .headline)) + Text(" · \(e.model ?? "")").font(.duo(15))
            }
        }.accessibilityElement(children: .combine)
    }
}

private struct StepLine: View {
    var code = true
    var name: String
    var title: String
    var status: String
    @Environment(\.look) private var look
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 9) {
            Group {
                switch status {
                case "running": Dot(tint: nil, busy: true, under: look.ground, size: 12)
                case "error": Image(systemName: "xmark").foregroundStyle(Color.bad).accessibilityLabel("Failed")
                case "stopped": Image(systemName: "minus").accessibilityLabel("Stopped")
                default: Image(systemName: "checkmark").accessibilityLabel("Done")
                }
            }.font(.system(.caption, weight: .bold)).foregroundStyle(Color.dim).frame(width: 16)
            Text(name).font(.duo(15, .bold)).lineLimit(1).layoutPriority(1)
            Text(title.components(separatedBy: "\n")[0]).font(code ? .code : .duo(14, .medium, .subheadline)).foregroundStyle(Color.dim).lineLimit(1).truncationMode(.middle)
            Spacer(minLength: 0)
        }.frame(minHeight: 32).accessibilityElement(children: .combine)
    }
}

private struct Steps: View {
    var list: [Entry]
    @State private var open = false
    var body: some View {
        let running = list.last { $0.status == "running" }, failed = list.filter { $0.status == "error" }.count, shots = list.reduce(0) { $0 + ($1.pictures ?? 0) }
        VStack(alignment: .leading, spacing: 4) {
            Button { withAnimation(.snappy(duration: 0.2)) { open.toggle() } } label: {
                HStack(spacing: 9) {
                    Text(Turn.sum(list)).font(.duo(15, .bold)).multilineTextAlignment(.leading)
                    if failed > 0 { Text("\(failed) failed").font(.duo(14, .demi, .subheadline)).foregroundStyle(Color.bad) }
                    Image(systemName: "chevron.right").font(.system(.caption2, weight: .bold)).foregroundStyle(Color.dim).rotationEffect(.degrees(open ? 90 : 0)).accessibilityHidden(true)
                    Spacer(minLength: 0)
                }.frame(minHeight: 36)
            }.buttonStyle(Quiet()).accessibilityValue(open ? "Expanded" : "Collapsed")
            if open { ForEach(list) { Step(e: $0) } } else if let r = running { StepLine(name: r.name ?? "", title: r.title ?? "", status: "running") }
            if shots > 0 { Text("\(shots) picture\(shots == 1 ? "" : "s"), on your Mac").font(.duo(14, .medium, .subheadline)).foregroundStyle(Color.dim) }
        }
    }
}
private struct Step: View {
    var e: Entry
    @State private var open = false
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { open.toggle() } label: { if e.type == "thinking" { StepLine(code: false, name: "Thinking", title: e.text ?? "", status: "ok") } else { StepLine(name: e.name ?? "", title: e.title ?? "", status: e.status ?? "") } }.buttonStyle(Quiet()).accessibilityValue(open ? "Expanded" : "Collapsed")
            if open {
                if e.type == "thinking" { Markdown(text: e.text ?? "").opacity(0.8) } else {
                    if let t = e.title, t.count > 30 { Mono(text: t, wrap: true) }
                    if let d = e.diff, !d.isEmpty { Diff(text: d) }
                    if let d = e.detail, !d.isEmpty { Mono(text: d, wrap: true) }
                    if let o = e.output, !o.isEmpty { Mono(text: o, wrap: true) } else if (e.diff ?? "").isEmpty, (e.detail ?? "").isEmpty { Text("No output").font(.duo(14)).foregroundStyle(Color.dim) }
                }
            }
        }
    }
}
private struct Helper: View {
    var e: Entry
    @State private var open = false
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { open.toggle() } label: { StepLine(code: false, name: "Helper: \(e.title ?? "")", title: [e.model, e.account].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "), status: e.status ?? "") }.buttonStyle(Quiet()).accessibilityValue(open ? "Expanded" : "Collapsed")
            if open { ForEach(Array((e.steps ?? []).enumerated()), id: \.offset) { StepLine(name: $1.name, title: $1.title, status: $1.status).padding(.leading, 20) }; if let t = e.text, !t.isEmpty { Markdown(text: t).padding(.leading, 20) } }
        }
    }
}
