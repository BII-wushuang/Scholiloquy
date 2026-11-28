// Test-only module Tauri: adapts invocation callbacks without running JavaScript.
import Foundation
public final class Invoke {
    private let data: Data
    private let callback: ([String: Any]) -> Void
    public init(_ payload: [String: Any], callback: @escaping ([String: Any]) -> Void) {
        data = try! JSONSerialization.data(withJSONObject: payload); self.callback = callback
    }
    public func parseArgs<T: Decodable>(_ type: T.Type) throws -> T { try JSONDecoder().decode(type, from: data) }
    public func resolve(_ value: [String: Any]) { callback(value) }
    public func reject(_ message: String) { callback(["error": message, "state": "error"]) }
}
