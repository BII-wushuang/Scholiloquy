fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios") {
        let target = std::env::var("TARGET").unwrap();
        let slice = if target.ends_with("-sim") || target.starts_with("x86_64") {
            "ios-arm64_x86_64-simulator"
        } else {
            "ios-arm64"
        };
        let root = std::path::PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap())
            .join("ios/Frameworks");
        let output =
            std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("kokoro-libs");
        std::fs::create_dir_all(&output).unwrap();
        let arch = if target.starts_with("x86_64") {
            "x86_64"
        } else {
            "arm64"
        };
        for (framework, library) in [
            ("sherpa-onnx", "libsherpa-onnx.a"),
            ("onnxruntime", "libonnxruntime.a"),
        ] {
            let source = root
                .join(format!("{framework}.xcframework"))
                .join(slice)
                .join(library);
            let info = std::process::Command::new("xcrun")
                .args(["lipo", "-info"])
                .arg(&source)
                .output()
                .unwrap();
            let destination = output.join(library);
            if String::from_utf8_lossy(&info.stdout).contains("Non-fat") {
                std::fs::copy(&source, &destination).unwrap();
            } else {
                assert!(std::process::Command::new("xcrun")
                    .arg("lipo")
                    .arg(&source)
                    .args(["-thin", arch, "-output"])
                    .arg(&destination)
                    .status()
                    .unwrap()
                    .success());
            }
            println!("cargo:rerun-if-changed={}", source.display());
        }
        println!("cargo:rustc-link-search=native={}", output.display());
        println!("cargo:rustc-link-lib=static=sherpa-onnx");
        println!("cargo:rustc-link-lib=static=onnxruntime");
        println!("cargo:rustc-link-lib=c++");
        println!("cargo:rustc-link-lib=framework=Accelerate");
        println!("cargo:rustc-link-lib=framework=CoreML");
        println!("cargo:rustc-link-lib=framework=MediaPlayer");
    }
    tauri_plugin::Builder::new(&["register_listener", "remove_listener"])
        .ios_path("ios")
        .build();
}
