fn main() {
    // Expose the Rust target triple so `lib.rs` can find the matching staged
    // sidecar directory under `resources/sidecars/<triple>/`.
    let target = std::env::var("TARGET").unwrap_or_default();
    println!("cargo:rustc-env=AGENTIC_ODI_TARGET_TRIPLE={target}");
    tauri_build::build()
}
