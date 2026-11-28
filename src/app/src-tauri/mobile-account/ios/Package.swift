// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "tauri-plugin-mobile-account",
    platforms: [.iOS("18.0")],
    products: [.library(name: "tauri-plugin-mobile-account", type: .static, targets: ["tauri-plugin-mobile-account"])],
    dependencies: [.package(name: "Tauri", path: "../.tauri/tauri-api")],
    targets: [
        .target(name: "KokoroCore", path: "KokoroCore", publicHeadersPath: "include"),
        .target(name: "tauri-plugin-mobile-account", dependencies: [.byName(name: "Tauri"), "KokoroCore"], path: "Sources")
    ],
    cxxLanguageStandard: .cxx17
)
