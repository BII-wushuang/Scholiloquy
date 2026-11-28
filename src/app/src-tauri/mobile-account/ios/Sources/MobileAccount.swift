import Security
import Tauri
import UIKit

private struct BrowserOptions: Decodable { let url: String }
private struct RecordOptions: Decodable { let value: String? }
private struct HandoffOptions: Decodable { let text: String }

class MobileAccountPlugin: Plugin {
    private var backgroundTask: UIBackgroundTaskIdentifier = .invalid
    private let service = "com.shuangwu.marginalia.chatgpt"

    @objc public func kokoroNarration(_ invoke: Invoke) throws { try KokoroNarration.shared.operation(invoke) }
    @objc public func kokoroSynthesize(_ invoke: Invoke) throws { try OnDeviceKokoro.shared.speech(invoke, stored: true) }
    @objc public func kokoroAudio(_ invoke: Invoke) throws { try KokoroPlayback.shared.operation(invoke) }
    @objc public func prepareKokoro(_ invoke: Invoke) { OnDeviceKokoro.shared.prepare(invoke) }
    @objc public func kokoroSpeech(_ invoke: Invoke) throws { try OnDeviceKokoro.shared.speech(invoke) }

    @objc public func showBrowser(_ invoke: Invoke) throws {
        let options = try invoke.parseArgs(BrowserOptions.self)
        guard let url = URL(string: options.url), url.scheme == "https",
              url.host == "auth.openai.com" else {
            invoke.reject("The sign-in address is invalid.")
            return
        }
        DispatchQueue.main.async {
            self.backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "ChatGPT sign-in") {
                self.endBackgroundTask()
            }
            UIApplication.shared.open(url, options: [:]) { opened in
                if opened { invoke.resolve() }
                else {
                    self.endBackgroundTask()
                    invoke.reject("Could not open your default browser.")
                }
            }
        }
    }

    @objc public func closeBrowser(_ invoke: Invoke) {
        DispatchQueue.main.async {
            self.endBackgroundTask()
            invoke.resolve()
        }
    }

    private func endBackgroundTask() {
        if backgroundTask != .invalid {
            UIApplication.shared.endBackgroundTask(backgroundTask)
            backgroundTask = .invalid
        }
    }

    @objc public func readReturnLink(_ invoke: Invoke) {
        DispatchQueue.main.async {
            guard let value = UIPasteboard.general.string, !value.isEmpty else {
                invoke.resolve(["value": NSNull()])
                return
            }
            invoke.resolve(["value": value])
        }
    }

    @objc public func readRecord(_ invoke: Invoke) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: "account",
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound {
            invoke.resolve(["value": NSNull()])
        } else if status == errSecSuccess, let data = result as? Data,
                  let value = String(data: data, encoding: .utf8) {
            invoke.resolve(["value": value])
        } else {
            invoke.reject("Unlock your device to access the saved ChatGPT account.")
        }
    }

    @objc public func writeRecord(_ invoke: Invoke) throws {
        let options = try invoke.parseArgs(RecordOptions.self)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: "account"
        ]
        guard let value = options.value else {
            let status = SecItemDelete(query as CFDictionary)
            if status == errSecSuccess || status == errSecItemNotFound { invoke.resolve() }
            else { invoke.reject("Could not remove the saved account.") }
            return
        }
        let data = Data(value.utf8)
        var status = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if status == errSecItemNotFound {
            var item = query
            item[kSecValueData as String] = data
            item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            status = SecItemAdd(item as CFDictionary, nil)
        }
        if status == errSecSuccess { invoke.resolve() }
        else { invoke.reject("Could not securely save the account.") }
    }

    @objc public func openClaude(_ invoke: Invoke) throws {
        let options = try invoke.parseArgs(HandoffOptions.self)
        DispatchQueue.main.async {
            UIPasteboard.general.setItems(
                [[UIPasteboard.typeAutomatic: options.text]],
                options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(600)]
            )
            UIApplication.shared.open(URL(string: "https://claude.ai/new")!) { opened in
                if opened { invoke.resolve() }
                else { invoke.reject("Your question was copied. Open Claude and paste it into a new chat.") }
            }
        }
    }
}

@_cdecl("init_plugin_mobile_account")
func initPlugin() -> Plugin { MobileAccountPlugin() }
