fn main() {
    // The icon is built into the .exe: build again when it changes (a
    // cached build otherwise keeps the old icon).
    for f in ["icons/icon.ico", "icons/icon.png", "icons/32x32.png"] {
        println!("cargo:rerun-if-changed={f}");
    }
    tauri_build::build()
}
