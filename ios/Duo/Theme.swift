import SwiftUI
import UIKit

// Duo's own look, from src/ui/style.css: the page takes the colour of whoever is answering,
// things you press are round, things you read are square.
private struct RGB {
    var r, g, b: Double
    init(_ hex: Int) { r = Double(hex >> 16 & 255) / 255; g = Double(hex >> 8 & 255) / 255; b = Double(hex & 255) / 255 }
    init(r: Double, g: Double, b: Double) { self.r = r; self.g = g; self.b = b }
    func mix(_ o: RGB, _ n: Double) -> RGB { RGB(r: r + (o.r - r) * n, g: g + (o.g - g) * n, b: b + (o.b - b) * n) }
    var ui: UIColor { UIColor(red: r, green: g, blue: b, alpha: 1) }
}
private func pair(_ light: RGB, _ dark: RGB) -> Color { Color(UIColor { $0.userInterfaceStyle == .dark ? dark.ui : light.ui }) }
private func pair(_ light: Int, _ dark: Int) -> Color { pair(RGB(light), RGB(dark)) }

extension Color {
    static let shell = pair(0xe9ece9, 0x191817), tile = pair(0xf3f5f3, 0x23211e), ink = Color(red: 0x17 / 255, green: 0x16 / 255, blue: 0x14 / 255)
    static let words = pair(0x1d1c1a, 0xf1ede6), dim = pair(0x55544f, 0xb5afa5), bad = pair(0xa52a1e, 0xff9d8f)
    static let added = pair(0xc6ecd0, 0x1c4430), removed = pair(0xfbd2ca, 0x5a2722)
    static let press = Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 1, alpha: 0.08) : UIColor(white: 0, alpha: 0.06) })
    static let rule = Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 1, alpha: 0.13) : UIColor(white: 0, alpha: 0.14) })
}

/// The colours of one account.
struct Look: Equatable {
    var who: Color
    var on: Color
    var ground: Color
    var lift: Color
    var well: Color

    private static let claude = [(0xd5673d, 0xdd8560, 0xfce6da, 0x2b1e1a), (0xd2607a, 0xec8f9c, 0xfbe3e7, 0x2f1a23), (0xb57a14, 0xecb257, 0xf8ebcd, 0x2d2413), (0xa46bc1, 0xc79be0, 0xf1e5f6, 0x261d2e)]
    private static let codex = [(0x25967a, 0x3fb596, 0xd9f1e8, 0x13281f), (0x3a88b0, 0x69b7d9, 0xdceef7, 0x14262f), (0x6c8f2a, 0xa5cd62, 0xe8f2d3, 0x202a13), (0x697dd4, 0x98a8f2, 0xe3e7fa, 0x1b2036)]
    private static let local = [(0x5b5a33, 0xebe1c8, 0xebead9, 0x29281f), (0x56616b, 0xc3ccd2, 0xe2e6e9, 0x23272a)]

    init(_ t: Tint?) {
        guard let t else { self.init(0x1d1c1a, 0xf1ede6, 0xf3f5f3, 0x23211e, on: .tile); return }
        let n = max(0, t.shade - 1) % 4
        let c = t.provider == "local" ? Look.local[n % 2] : (t.provider == "codex" ? Look.codex : Look.claude)[n]
        self.init(c.0, c.1, c.2, c.3, on: t.provider == "local" ? pair(0xffffff, 0x171614) : .ink)
    }
    private init(_ wl: Int, _ wd: Int, _ gl: Int, _ gd: Int, on: Color) {
        who = pair(wl, wd); ground = pair(gl, gd); self.on = on
        lift = pair(RGB(0xffffff), RGB(gd).mix(RGB(0xffffff), 0.09)); well = pair(RGB(gl).mix(RGB(0xffffff), 0.62), RGB(gd).mix(RGB(0), 0.36))
    }
}
private struct LookKey: EnvironmentKey { static let defaultValue = Look(nil) }
extension EnvironmentValues { var look: Look { get { self[LookKey.self] } set { self[LookKey.self] = newValue } } }

extension Font {
    enum Heft: String { case medium = "AvenirNext-Medium", demi = "AvenirNext-DemiBold", bold = "AvenirNext-Bold" }
    static func duo(_ size: CGFloat, _ h: Heft = .medium, _ style: TextStyle = .body) -> Font { .custom(h.rawValue, size: size, relativeTo: style) }
    static let code = Font.system(.footnote, design: .monospaced)
}

// ---- the three parts of the icon ----
/// left crescent = Claude, right crescent = ChatGPT, the lens between = local
struct Mark: Shape {
    var provider: String
    func path(in box: CGRect) -> Path {
        func disc(_ x: CGFloat) -> Path { Path(ellipseIn: CGRect(x: x - 190, y: 0, width: 380, height: 380)) }
        let w: CGFloat = provider == "local" ? 176 : 292, k = min(box.width / w, box.height / 380)
        let p = provider == "local" ? disc(190).intersection(disc(-14)) : provider == "codex" ? disc(102).subtracting(disc(-102)) : disc(190).subtracting(disc(394))
        return p.applying(CGAffineTransform(translationX: box.midX - w * k / 2, y: box.midY - 190 * k).scaledBy(x: k, y: k))
    }
}

/// How much of a disc is still lit when a shadow of the same size covers exactly the used share of its area.
struct Lit: Shape {
    var used: Double // 0...1
    var animatableData: Double { get { used } set { used = newValue } }
    /// Distance between the two centres, in radii.
    static func gap(_ used: Double) -> Double {
        var a = 0.0, b = 2.0
        for _ in 0..<30 { let m = (a + b) / 2; if (2 * acos(m / 2) - m / 2 * sqrt(4 - m * m)) / .pi > used { a = m } else { b = m } }
        return a
    }
    func path(in box: CGRect) -> Path {
        let r = min(box.width, box.height) / 2; let c = CGPoint(x: box.midX, y: box.midY); let disc = Path(ellipseIn: CGRect(x: c.x - r, y: c.y - r, width: 2 * r, height: 2 * r))
        if used <= 0.004 { return disc }; if used >= 0.996 { return Path() }
        return disc.subtracting(disc.offsetBy(dx: Lit.gap(used) * r, dy: 0))
    }
}

struct Eclipse: View {
    var used: Double?
    var tint: Tint?
    var size: CGFloat = 46
    var body: some View {
        let l = Look(tint); let out = (used ?? 0) >= 99.6
        ZStack {
            Circle().fill(used == nil ? .clear : l.who.opacity(out ? 0.08 : 0.16)).overlay(Circle().strokeBorder(l.who.opacity(out ? 1 : 0.55), style: StrokeStyle(lineWidth: out ? 1.75 : 1, dash: used == nil ? [3, 3] : [])))
            if let used { Lit(used: used / 100).fill(l.who).rotationEffect(.degrees(tint?.provider == "codex" ? 180 : tint?.provider == "claude" ? 0 : -90)) }
        }.frame(width: size, height: size).accessibilityHidden(true)
    }
}

/// A chat's mark. While it works, a shadow passes over it.
struct Dot: View {
    var tint: Tint?
    var busy = false
    var under: Color
    var size: CGFloat = 14
    @Environment(\.accessibilityReduceMotion) private var still
    @ScaledMetric private var scale: CGFloat = 1
    var body: some View {
        let l = Look(tint)
        Group {
            if busy {
                TimelineView(.animation(minimumInterval: 1 / 30, paused: still)) { t in
                    let s = size * scale; let p = still ? 0.72 : t.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 2.2) / 2.2
                    Circle().fill(l.who).overlay(Circle().fill(under).scaleEffect(1.08).offset(x: (p * 2.1 - 1.05) * s)).clipShape(Circle())
                }
            } else if let tint { Mark(provider: tint.provider).fill(l.who) } else { Circle().strokeBorder(Color.dim, lineWidth: 1.5).padding(2) }
        }.frame(width: size * scale, height: size * scale).accessibilityHidden(true)
    }
}

// ---- buttons ----
struct Primary: ButtonStyle {
    @Environment(\.look) private var look; @Environment(\.isEnabled) private var on
    func makeBody(configuration c: Configuration) -> some View {
        c.label.font(.duo(16, .bold)).foregroundStyle(look.on).padding(.horizontal, 20).padding(.vertical, 11).frame(minHeight: 44).background(look.who, in: Capsule()).opacity(!on ? 0.4 : c.isPressed ? 0.75 : 1)
    }
}
struct Outline: ButtonStyle {
    @Environment(\.isEnabled) private var on
    func makeBody(configuration c: Configuration) -> some View {
        c.label.font(.duo(16, .demi)).foregroundStyle(Color.words).padding(.horizontal, 18).padding(.vertical, 11).frame(minHeight: 44).background(c.isPressed ? Color.press : .clear, in: Capsule()).overlay(Capsule().strokeBorder(Color.rule, lineWidth: 1.5)).contentShape(Capsule()).opacity(on ? 1 : 0.4)
    }
}
struct Quiet: ButtonStyle {
    var fades = false
    @Environment(\.isEnabled) private var on
    func makeBody(configuration c: Configuration) -> some View { c.label.opacity(fades && !on ? 0.35 : c.isPressed ? 0.6 : 1).contentShape(Rectangle()) }
}

func when(_ ms: Double) -> String {
    let m = Int((ms / 1000 - Date().timeIntervalSince1970) / 60)
    if m <= 0 { return "now" }; if m < 60 { return "in \(m) min" }; if m < 1440 { return "in \(m / 60) h \(m % 60) min" }
    return Date(timeIntervalSince1970: ms / 1000).formatted(.dateTime.weekday(.abbreviated).hour().minute())
}
func ago(_ ms: Double) -> String {
    let m = Int((Date().timeIntervalSince1970 - ms / 1000) / 60)
    if m < 1 { return "Just now" }; if m < 60 { return "\(m) min ago" }; if m < 1440 { return "\(m / 60) h ago" }
    return Date(timeIntervalSince1970: ms / 1000).formatted(.dateTime.month(.abbreviated).day())
}
