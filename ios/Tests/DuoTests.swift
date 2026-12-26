import SwiftUI
import XCTest
@testable import Duo

@MainActor final class DuoTests: XCTestCase {
    let secret = String(repeating: "s", count: 43), pin = String(repeating: "f", count: 43)
    private func code(_ h: String, v: String = "1", p: String = "47615") -> PairCode? { PairCode("duo://pair?v=\(v)&h=\(h)&p=\(p)&f=\(pin)&s=\(secret)&n=My+Mac") }

    func testPairingCodeOnlyPointsAtTailscale() {
        XCTAssertEqual(code("100.120.5.6")?.name, "My Mac"); XCTAssertEqual(code("100.120.5.6")?.port, 47615)
        for bad in ["8.8.8.8", "100.63.1.1", "100.128.1.1", "example.com", "100.64.1", "100.64.1.1.evil.com", "0100.64.1.300", ""] { XCTAssertNil(code(bad), bad) }
        XCTAssertNil(code("100.64.1.1", v: "2")); XCTAssertNil(code("100.64.1.1", p: "0")); XCTAssertNil(PairCode("https://pair?v=1")); XCTAssertNil(PairCode("hello"))
    }
    func testWordsThatArriveTwiceShowOnce() {
        let c = OpenChat("x"); func add(_ at: Int, _ t: String) -> Bool { c.add(id: "a", kind: "assistant", at: at, text: t, accountId: nil, provider: nil) }
        XCTAssertTrue(add(0, "Hé 👋🏽")); let n = "Hé 👋🏽".utf16.count
        XCTAssertTrue(add(n, " you")); XCTAssertTrue(add(n, " you")); XCTAssertTrue(add(n, " you there")); XCTAssertEqual(c.partial[0].text, "Hé 👋🏽 you there")
        XCTAssertFalse(add(500, "x")); XCTAssertFalse(c.add(id: "new", kind: "assistant", at: 9, text: "x", accountId: nil, provider: nil))
        c.put(Entry(id: "e", type: "assistant", text: "done", streamId: "a")); c.put(Entry(id: "e", type: "assistant", text: "done", streamId: "a")); XCTAssertEqual(c.entries.count, 1); XCTAssertTrue(c.partial.isEmpty)
    }
    func testTheShadowCoversTheUsedShare() {
        for u in [0.1, 0.34, 0.5, 0.9] { let d = Lit.gap(u); XCTAssertEqual((2 * acos(d / 2) - d / 2 * sqrt(4 - d * d)) / .pi, u, accuracy: 0.001) }
        XCTAssertTrue(Lit(used: 1).path(in: CGRect(x: 0, y: 0, width: 40, height: 40)).isEmpty)
    }
    func testMarkdownBlocks() {
        XCTAssertEqual(Block.parse("Hi\nthere\n\n## A\n- one\n  - two\n1. x\n```js\na\n\nb\n```\n> q\n\n|a|b|\n|-|-|\n|1|2|\n\n---"), [.text("Hi\nthere"), .heading(2, "A"), .item(0, "•", "one"), .item(1, "•", "two"), .item(0, "1.", "x"), .code("a\n\nb"), .quote("q"), .table([["a", "b"], ["1", "2"]]), .line])
        XCTAssertEqual(Block.parse("```\nstill open"), [.code("still open")])
    }
    func testTurnsFollowTheAccountAndFoldSteps() {
        let tint: (String?, String?) -> Tint? = { id, p in Tint(provider: p ?? "", shade: id == "b" ? 2 : 1) }
        let l = [Entry(id: "1", type: "user", text: "x"), Entry(id: "2", type: "tool", name: "Read", title: "a"), Entry(id: "3", type: "tool", name: "Read", title: "b"), Entry(id: "4", type: "tool", name: "Bash", title: "c"), Entry(id: "5", type: "assistant", accountId: "a", provider: "claude"), Entry(id: "6", type: "switch", provider: "codex", toId: "b")]
        let t = Turn.make(l, [Partial(id: "s", kind: "assistant", text: "w", accountId: "b", provider: "codex")], start: nil, tint: tint)
        XCTAssertEqual(t.map(\.tint), [Tint(provider: "claude", shade: 1), Tint(provider: "codex", shade: 2)]); XCTAssertEqual(t[0].items.count, 3); XCTAssertEqual(t[1].items.count, 2)
        XCTAssertEqual(Turn.sum(Array(l[1...3])), "Read 2 files, ran 1 command")
    }
}
private extension Entry {
    init(id: String, type: String, text: String? = nil, streamId: String? = nil, name: String? = nil, title: String? = nil, accountId: String? = nil, provider: String? = nil, toId: String? = nil) {
        self.init(id: id, type: type, text: text, files: nil, streamId: streamId, accountId: accountId, provider: provider, cut: nil, from: nil, to: nil, fromId: nil, toId: toId, fromProvider: nil, model: nil, why: nil, name: name, title: title, detail: nil, diff: nil, output: nil, status: nil, pictures: nil, account: nil, steps: nil)
    }
}
