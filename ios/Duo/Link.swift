import CryptoKit
import Foundation
import Security

/// What the code on the Mac says: where Duo is, what its certificate looks like, and a secret that works once.
struct PairCode: Equatable {
    var host: String
    var port: Int
    var pin: String
    var secret: String
    var name: String

    init?(_ text: String) {
        guard let c = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)), c.scheme == "duo", c.host == "pair" else { return nil }
        let q = Dictionary((c.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { a, _ in a })
        guard q["v"] == "1", let h = q["h"], PairCode.allowed(h), let p = Int(q["p"] ?? ""), (1...65535).contains(p),
              let f = q["f"], f.count == 43, let s = q["s"], s.count >= 20 else { return nil }
        host = h; port = p; pin = f; secret = s
        name = String((q["n"] ?? "").replacingOccurrences(of: "+", with: " ").prefix(40))
    }

    /// Only Tailscale addresses, so a code can never point this app at a stranger's server on the internet.
    static func allowed(_ host: String) -> Bool {
        #if targetEnvironment(simulator)
        if host == "127.0.0.1" { return true }
        #endif
        let parts = host.split(separator: ".", omittingEmptySubsequences: false).map { UInt8($0) }
        guard parts.count == 4, !parts.contains(nil) else { return false }
        return parts[0] == 100 && (64...127).contains(parts[1]!)
    }
}

/// A Mac this phone is paired with. Lives in the Keychain, on this phone only.
struct Mac: Codable, Equatable {
    var host: String
    var port: Int
    var pin: String
    var token: String
    var name: String

    private static let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "com.silasclough.duo.remote", kSecAttrAccount as String: "mac"]
    static func load() -> Mac? {
        var out: CFTypeRef?
        guard SecItemCopyMatching(query.merging([kSecReturnData as String: true]) { a, _ in a } as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return try? JSONDecoder().decode(Mac.self, from: d)
    }
    @discardableResult func save() -> Bool {
        SecItemDelete(Mac.query as CFDictionary)
        guard let d = try? JSONEncoder().encode(self) else { return false }
        return SecItemAdd(Mac.query.merging([kSecValueData as String: d, kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]) { a, _ in a } as CFDictionary, nil) == errSecSuccess
    }
    static func forget() { SecItemDelete(query as CFDictionary) }
}

enum LinkError: Error, Equatable {
    case unreachable, wrongMac, removed
    case refused(String)
}

/// Talks to Duo on the Mac: https, and only with the exact certificate that was in the pairing code.
final class Link: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let base: URL
    private let pin: String
    private let token: String?
    private let lock = NSLock()
    private var mismatch = false
    private var session: URLSession!

    init(host: String, port: Int, pin: String, token: String?) {
        base = URL(string: "https://\(host):\(port)")!; self.pin = pin; self.token = token
        super.init()
        let c = URLSessionConfiguration.ephemeral
        c.urlCache = nil; c.httpCookieStorage = nil; c.httpShouldSetCookies = false; c.tlsMinimumSupportedProtocolVersion = .TLSv13
        c.connectionProxyDictionary = [:]; c.waitsForConnectivity = false; c.httpMaximumConnectionsPerHost = 6
        session = URLSession(configuration: c, delegate: self, delegateQueue: nil)
    }
    convenience init(_ m: Mac) { self.init(host: m.host, port: m.port, pin: m.pin, token: m.token) }
    func close() { session.invalidateAndCancel() }

    static func fingerprint(_ der: Data) -> String {
        Data(SHA256.hash(data: der)).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
    // Ordinary requests ask the first of these, streamed ones the second.
    func urlSession(_ s: URLSession, didReceive c: URLAuthenticationChallenge) async -> (URLSession.AuthChallengeDisposition, URLCredential?) { verify(c) }
    func urlSession(_ s: URLSession, task: URLSessionTask, didReceive c: URLAuthenticationChallenge) async -> (URLSession.AuthChallengeDisposition, URLCredential?) { verify(c) }
    private func verify(_ c: URLAuthenticationChallenge) -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        guard c.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust, let trust = c.protectionSpace.serverTrust,
              let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first, Link.fingerprint(SecCertificateCopyData(leaf) as Data) == pin else {
            lock.withLock { mismatch = true }
            return (.cancelAuthenticationChallenge, nil)
        }
        return (.useCredential, URLCredential(trust: trust))
    }
    // The Mac never sends the phone anywhere else.
    func urlSession(_ s: URLSession, task: URLSessionTask, willPerformHTTPRedirection r: HTTPURLResponse, newRequest: URLRequest) async -> URLRequest? { nil }

    private func request(_ method: String, _ path: String, query: [String: String] = [:], body: Data? = nil, timeout: TimeInterval) -> URLRequest {
        var c = URLComponents(url: base.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty { c.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) } }
        var r = URLRequest(url: c.url!, timeoutInterval: timeout)
        r.httpMethod = method; r.httpBody = body
        if body != nil { r.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        if let token { r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        return r
    }
    private func explain(_ e: Error) -> Error {
        if lock.withLock({ mismatch }) { return LinkError.wrongMac }
        if e is LinkError || e is CancellationError { return e }
        if (e as? URLError)?.code == .cancelled { return CancellationError() }
        return e is URLError ? LinkError.unreachable : e
    }
    private struct Fault: Decodable { var error: String }
    private func check(_ r: URLResponse, _ d: Data) throws {
        let code = (r as? HTTPURLResponse)?.statusCode ?? 0
        guard code != 200 else { return }
        if code == 401 { throw LinkError.removed }
        throw LinkError.refused((try? JSONDecoder().decode(Fault.self, from: d))?.error ?? "Duo on your Mac could not do that.")
    }

    func get<T: Decodable>(_ path: String, _ query: [String: String] = [:]) async throws -> T {
        do { let (d, r) = try await session.data(for: request("GET", path, query: query, timeout: 15)); try check(r, d); return try JSONDecoder().decode(T.self, from: d) } catch { throw explain(error) }
    }
    func post<T: Decodable, B: Encodable>(_ path: String, _ body: B) async throws -> T {
        do { let (d, r) = try await session.data(for: request("POST", path, body: JSONEncoder().encode(body), timeout: 15)); try check(r, d); return try JSONDecoder().decode(T.self, from: d) } catch { throw explain(error) }
    }

    struct Event { let id: String?; let name: String; let data: Data }
    /// Live updates. Duo says something at least every 15 seconds, so 40 quiet seconds means the connection is gone.
    func events(chat: String?, after: String?) -> AsyncThrowingStream<Event, Error> {
        var q: [String: String] = [:]; q["chat"] = chat; q["after"] = after
        let r = request("GET", "/v1/events", query: q, timeout: 40)
        return AsyncThrowingStream { out in
            let t = Task {
                do {
                    let (bytes, response) = try await session.bytes(for: r, delegate: self)
                    if (response as? HTTPURLResponse)?.statusCode != 200 { var d = Data(); for try await b in bytes { d.append(b) }; try check(response, d) }
                    var id: String?, name = ""
                    for try await line in bytes.lines { // each event ends with its data line
                        if line.hasPrefix("id: ") { id = String(line.dropFirst(4)) } else if line.hasPrefix("event: ") { name = String(line.dropFirst(7)) } else if line.hasPrefix("data: ") {
                            out.yield(Event(id: id, name: name, data: Data(line.dropFirst(6).utf8))); id = nil; name = ""
                        }
                    }
                    out.finish(throwing: LinkError.unreachable)
                } catch { out.finish(throwing: explain(error)) }
            }
            out.onTermination = { _ in t.cancel() }
        }
    }
}
