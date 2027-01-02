//! Link static VC runtime on Windows MSVC to match sherpa-onnx's /MT prebuilt static libraries
//! and tauri-build's default staticVCRuntime setting.
fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    static_vcruntime::metabuild();
}
