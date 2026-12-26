import SwiftUI

/// The parts of Markdown that replies use, as blocks. Text inside a block is handled by AttributedString.
enum Block: Equatable {
    case text(String), heading(Int, String), item(Int, String, String), code(String), quote(String), table([[String]]), line

    static func parse(_ s: String) -> [Block] {
        var out: [Block] = [], para: [String] = []; let lines = s.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n"); var i = 0
        func end() { if !para.isEmpty { out.append(.text(para.joined(separator: "\n"))); para = [] } }
        func cells(_ l: String) -> [String] { var t = l.trimmingCharacters(in: .whitespaces); if t.hasPrefix("|") { t.removeFirst() }; if t.hasSuffix("|") { t.removeLast() }; return t.components(separatedBy: "|").map { $0.trimmingCharacters(in: .whitespaces) } }
        while i < lines.count {
            let l = lines[i], t = l.trimmingCharacters(in: .whitespaces)
            if t.hasPrefix("```") || t.hasPrefix("~~~") {
                end(); let fence = String(t.prefix(3)); var code: [String] = []; i += 1
                while i < lines.count, !lines[i].trimmingCharacters(in: .whitespaces).hasPrefix(fence) { code.append(lines[i]); i += 1 }
                out.append(.code(code.joined(separator: "\n")))
            } else if t.isEmpty { end() } else if let m = t.firstMatch(of: /^(#{1,6})\s+(.+?)\s*#*$/) { end(); out.append(.heading(m.1.count, String(m.2))) } else if t.wholeMatch(of: /(-\s*){3,}|(\*\s*){3,}|(_\s*){3,}/) != nil { end(); out.append(.line) } else if let m = l.firstMatch(of: /^(\s*)([-*+]|\d{1,4}[.)])\s+(.*)$/) {
                end(); let mark = String(m.2); out.append(.item(min(4, m.1.count / 2), mark.first!.isNumber ? mark : "•", String(m.3)))
            } else if t.hasPrefix(">") { end(); var q = [String(t.dropFirst()).trimmingCharacters(in: .whitespaces)]; while i + 1 < lines.count, lines[i + 1].trimmingCharacters(in: .whitespaces).hasPrefix(">") { i += 1; q.append(String(lines[i].trimmingCharacters(in: .whitespaces).dropFirst()).trimmingCharacters(in: .whitespaces)) }; out.append(.quote(q.joined(separator: "\n"))) } else if t.contains("|"), i + 1 < lines.count, lines[i + 1].contains("-"), lines[i + 1].wholeMatch(of: /[\s|:\-]+/) != nil, lines[i + 1].contains("|") {
                end(); var rows = [cells(l)]; i += 1; while i + 1 < lines.count, lines[i + 1].contains("|") { i += 1; rows.append(cells(lines[i])) }
                out.append(.table(rows))
            } else if para.isEmpty, l.hasPrefix("  "), case .item(let d, let m, let x)? = out.last { out[out.count - 1] = .item(d, m, x + "\n" + t) } else { para.append(t) }
            i += 1
        }
        end(); return out
    }
}

struct Markdown: View {
    var text: String
    @Environment(\.look) private var look
    var body: some View {
        VStack(alignment: .leading, spacing: 12) { ForEach(Array(Block.parse(text).enumerated()), id: \.offset) { _, b in block(b) } }
            .font(.duo(16)).foregroundStyle(Color.words).tint(Color.words).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
            .environment(\.openURL, OpenURLAction { ["https", "http", "mailto"].contains($0.scheme ?? "") ? .systemAction : .discarded })
    }
    @ViewBuilder private func block(_ b: Block) -> some View {
        switch b {
        case .text(let s): Text(inline(s)).lineSpacing(4)
        case .heading(let n, let s): Text(inline(s)).font(.duo(n < 3 ? 19 : 17, .bold, .headline)).padding(.top, 6).accessibilityAddTraits(.isHeader)
        case .item(let d, let m, let s): HStack(alignment: .firstTextBaseline, spacing: 8) { Text(m).font(.duo(16, .bold)).foregroundStyle(look.who).accessibilityHidden(m == "•"); Text(inline(s)).lineSpacing(4) }.padding(.leading, CGFloat(d) * 18).padding(.vertical, -3).accessibilityElement(children: .combine)
        case .code(let s): Mono(text: s)
        case .quote(let s): HStack(spacing: 12) { Rectangle().fill(look.who).frame(width: 3); Text(inline(s)).foregroundStyle(Color.dim) }.fixedSize(horizontal: false, vertical: true)
        case .line: Rectangle().fill(Color.rule).frame(height: 1.5).accessibilityHidden(true)
        case .table(let rows):
            ScrollView(.horizontal, showsIndicators: false) {
                Grid(alignment: .leading, horizontalSpacing: 20, verticalSpacing: 8) {
                    ForEach(Array(rows.enumerated()), id: \.offset) { i, r in
                        GridRow { ForEach(Array(r.enumerated()), id: \.offset) { _, c in Text(inline(c)).font(.duo(15, i == 0 ? .bold : .medium)).frame(maxWidth: 260, alignment: .leading) } }
                        Rectangle().fill(Color.rule).frame(height: 1).gridCellUnsizedAxes(.horizontal)
                    }
                }
            }
        }
    }
    private func inline(_ s: String) -> AttributedString {
        guard var a = try? AttributedString(markdown: s, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible)) else { return AttributedString(s) }
        for r in a.runs {
            if r.inlinePresentationIntent?.contains(.code) == true { a[r.range].font = .system(.subheadline, design: .monospaced); a[r.range].backgroundColor = look.well }
            if r.link != nil { a[r.range].underlineStyle = .single }
        }
        return a
    }
}

/// Code and command output: square, on a darker ground, scrolls sideways.
struct Mono: View {
    var text: String
    var wrap = false
    @Environment(\.look) private var look
    var body: some View {
        Group { if wrap { words.fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading) } else { ScrollView(.horizontal, showsIndicators: false) { words } } }.background(look.well)
    }
    private var words: some View { Text(text).font(.code).foregroundStyle(Color.words).textSelection(.enabled).padding(.horizontal, 14).padding(.vertical, 12) }
}
struct Diff: View {
    var text: String
    @Environment(\.look) private var look
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(text.components(separatedBy: "\n").enumerated()), id: \.offset) { _, l in
                Text(l.isEmpty ? " " : l).font(.code).foregroundStyle(l.hasPrefix("@@") ? Color.dim : .words).padding(.horizontal, 14).padding(.vertical, 1.5).frame(maxWidth: .infinity, alignment: .leading)
                    .background(l.hasPrefix("+") ? Color.added : l.hasPrefix("-") ? Color.removed : .clear)
                    .accessibilityLabel(l.hasPrefix("+") ? "Added: \(l.dropFirst())" : l.hasPrefix("-") ? "Removed: \(l.dropFirst())" : l)
            }
        }.padding(.vertical, 8).background(look.well).textSelection(.enabled)
    }
}
