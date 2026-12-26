import SwiftUI

/// A question from an assistant: may it do something, which option, is this plan right.
struct AskCard: View {
    var ask: Ask
    var more: Int
    @Environment(Duo.self) private var duo
    @Environment(\.look) private var look
    @State private var busy = false
    @State private var armed = false
    @State private var picks: [String: [String]] = [:]
    @State private var other: [String: String] = [:]
    @State private var tall: CGFloat = 0
    private let most: CGFloat = 320

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if !ask.from.isEmpty || more > 0 { Text([ask.from, more > 0 ? "\(more) more after this" : ""].filter { !$0.isEmpty }.joined(separator: " · ")).font(.duo(13, .demi, .footnote)).foregroundStyle(Color.dim) }
            if ask.type != "question" { Text(title).font(.duo(19, .bold, .headline)).accessibilityAddTraits(.isHeader) }
            ScrollView { content.frame(maxWidth: .infinity, alignment: .leading).onGeometryChange(for: CGFloat.self) { $0.size.height } action: { tall = $0 } }
                .frame(maxHeight: min(tall, most)).scrollBounceBehavior(.basedOnSize)
            if tall > most { Text("Scroll to read all of it").font(.duo(13, .medium, .footnote)).foregroundStyle(Color.dim) }
            if ask.tooLong == true { Text("Only the start is shown. This is too long to check on a phone, so allow it on your Mac.").font(.duo(14, .demi, .subheadline)) }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { yes; always; no }
                VStack(alignment: .leading, spacing: 8) { HStack(spacing: 8) { yes; no }; always }
                VStack(alignment: .leading, spacing: 8) { yes; always; no }
            }
        }
        .padding(18).background(look.lift, in: RoundedRectangle(cornerRadius: 26)).disabled(busy)
        // A card that appears under a finger must not count as an answer.
        .task { try? await Task.sleep(for: .seconds(0.7)); armed = true }
        .accessibilityElement(children: .contain)
    }
    private var title: String {
        switch ask.type {
        case "plan": "Plan ready"
        case "switch": ask.text ?? ""
        default: ask.name == "Bash" || ask.name == "Command" ? "Run this command?" : "Allow \(ask.name ?? "this")?"
        }
    }
    @ViewBuilder private var content: some View {
        switch ask.type {
        case "plan": Markdown(text: ask.plan ?? "")
        case "switch":
            VStack(alignment: .leading, spacing: 6) {
                Text("Carry on with \(ask.to ?? "") using \(ask.model ?? "")?")
                if let n = ask.note, !n.isEmpty { Text(n).font(.duo(14)).foregroundStyle(Color.dim) }
            }
        case "question": VStack(alignment: .leading, spacing: 18) { ForEach(ask.questions ?? []) { question($0) } }
        default:
            VStack(alignment: .leading, spacing: 8) {
                if let t = ask.title, !t.isEmpty { Mono(text: t, wrap: true) }
                if let d = ask.diff, !d.isEmpty { Diff(text: d) }
                if let d = ask.detail, !d.isEmpty { Mono(text: d, wrap: true) }
                if let r = ask.reason, !r.isEmpty { Text(r).font(.duo(14)).foregroundStyle(Color.dim) }
            }
        }
    }
    @ViewBuilder private func question(_ q: Ask.Question) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(q.question).font(.duo(18, .bold, .headline)).accessibilityAddTraits(.isHeader)
            ForEach(q.options, id: \.self) { o in option(q, o, on: picks[q.id]?.contains(o.label) == true) }
            if q.other {
                let t = Binding { other[q.id] ?? "" } set: { other[q.id] = $0; if !q.multi, !$0.isEmpty { picks[q.id] = [] } }
                Group { if q.secret { SecureField("Something else…", text: t) } else { TextField("Something else…", text: t, axis: .vertical).lineLimit(1...4) } }
                    .padding(.horizontal, 16).padding(.vertical, 11).overlay(RoundedRectangle(cornerRadius: 20).strokeBorder(Color.rule, lineWidth: 1.5)).accessibilityLabel("Other answer: \(q.question)")
            }
        }
    }
    private func option(_ q: Ask.Question, _ o: Ask.Option, on: Bool) -> some View {
        Button {
            if !q.multi { picks[q.id] = [o.label]; other[q.id] = nil } else if on { picks[q.id]?.removeAll { $0 == o.label } } else { picks[q.id, default: []].append(o.label) }
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 11) {
                Image(systemName: on ? (q.multi ? "checkmark.square.fill" : "largecircle.fill.circle") : (q.multi ? "square" : "circle")).foregroundStyle(on ? look.who : .dim).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) { Text(o.label).font(.duo(16, .demi)); if !o.description.isEmpty { Text(o.description).font(.duo(14)).foregroundStyle(Color.dim) } }.multilineTextAlignment(.leading)
                Spacer(minLength: 0)
            }.padding(.vertical, 8).frame(minHeight: 44)
        }.buttonStyle(Quiet()).accessibilityAddTraits(on ? .isSelected : [])
    }
    private var answers: [String: [String]] {
        var out: [String: [String]] = [:]
        for q in ask.questions ?? [] { let t = (other[q.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines); out[q.id] = (picks[q.id] ?? []) + (t.isEmpty ? [] : [t]) }
        return out
    }
    @ViewBuilder private var yes: some View {
        let t = ask.type == "question" ? "Send answer" : ask.type == "plan" ? "Approve and start" : ask.type == "switch" ? "Switch and continue" : "Allow once"
        if ask.tooLong != true { Button(t) { go("allow") }.buttonStyle(Primary()).disabled(ask.type == "question" && answers.values.contains { $0.isEmpty }) }
    }
    @ViewBuilder private var always: some View { if ask.canAlways == true, ask.tooLong != true { Button("Allow for this chat") { go("always") }.buttonStyle(Outline()) } }
    private var no: some View {
        Button(ask.type == "question" ? "Skip" : ask.type == "plan" ? "Keep planning" : ask.type == "switch" ? ask.other.map { "Skip to \($0)" } ?? "Stop here" : "Don’t allow") { go("deny") }.buttonStyle(Outline())
    }
    private func go(_ d: String) {
        guard armed, !busy else { return }
        busy = true
        Task { await duo.answer(ask, d, ask.type == "question" && d == "allow" ? answers : nil); busy = false }
    }
}
