//! Starting Riftclip when the user signs in to Windows: a value under the
//! user's `Run` registry key pointing at this program. It always points at
//! the copy that last applied the setting, so moving the program (the install
//! script) keeps it right.

/// Turn starting at sign-in on or off for the program now running.
pub fn apply(enabled: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::core::w;
        use windows::Win32::System::Registry::{RegDeleteKeyValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ};
        let key = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
        let name = w!("Riftclip");
        unsafe {
            if enabled {
                let exe = std::env::current_exe().map_err(|e| e.to_string())?;
                let value: Vec<u16> = format!("\"{}\"", exe.display()).encode_utf16().chain([0]).collect();
                let bytes = (value.len() * 2) as u32;
                let r = RegSetKeyValueW(HKEY_CURRENT_USER, key, name, REG_SZ.0, Some(value.as_ptr().cast()), bytes);
                if r.is_err() {
                    return Err(format!("could not turn on starting with Windows (error {})", r.0));
                }
            } else {
                // Missing already is fine.
                let _ = RegDeleteKeyValueW(HKEY_CURRENT_USER, key, name);
            }
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Ok(())
    }
}
