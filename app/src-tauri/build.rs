fn main() {
    // The commit this build is made from, for the update check.
    let git = |args: &[&str]| {
        std::process::Command::new("git")
            .args(args)
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .unwrap_or_default()
    };
    println!("cargo:rustc-env=RIFTCLIP_COMMIT={}", git(&["rev-parse", "HEAD"]));
    println!("cargo:rustc-env=RIFTCLIP_COMMIT_DATE={}", git(&["log", "-1", "--format=%cI"]));
    // Rebuild the stamp when the checked-out commit changes.
    if let Some(dir) = (!git(&["rev-parse", "--git-dir"]).is_empty()).then(|| git(&["rev-parse", "--absolute-git-dir"])) {
        println!("cargo:rerun-if-changed={dir}/HEAD");
        println!("cargo:rerun-if-changed={dir}/refs/heads");
        println!("cargo:rerun-if-changed={dir}/packed-refs");
    }
    tauri_build::build()
}
