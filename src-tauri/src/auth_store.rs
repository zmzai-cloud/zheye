const SERVICE: &str = "cloud.zmzai.tome";
const ACCOUNT: &str = "pat";

/// Development escape hatch: set TOME_PAT to skip Keychain while testing.
pub fn load_pat() -> Option<String> {
    if let Ok(value) = std::env::var("TOME_PAT") {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    keyring::Entry::new(SERVICE, ACCOUNT)
        .ok()?
        .get_password()
        .ok()
        .filter(|value| !value.is_empty())
}

pub fn save_pat(token: &str) -> Result<(), String> {
    let entry = keyring::Entry::new(SERVICE, ACCOUNT).map_err(|err| err.to_string())?;
    entry.set_password(token).map_err(|err| err.to_string())
}

pub fn delete_pat() -> Result<(), String> {
    if std::env::var("TOME_PAT").is_ok() {
        return Ok(());
    }
    let entry = keyring::Entry::new(SERVICE, ACCOUNT).map_err(|err| err.to_string())?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => {}
        Err(err) => return Err(err.to_string()),
    }
    if let Ok(profile) = keyring::Entry::new(SERVICE, PROFILE) {
        let _ = profile.delete_credential();
    }
    Ok(())
}

// The CLI reads the raw PAT from its original item. Bind the separate display
// name to that credential so a replaced PAT cannot inherit another user's name.
const PROFILE: &str = "account-profile";

pub fn load_display_name(token: &str) -> Option<String> {
    let raw = keyring::Entry::new(SERVICE, PROFILE)
        .ok()?
        .get_password()
        .ok()?;
    let (binding, name): (String, String) = serde_json::from_str(&raw).ok()?;
    (binding == zheye_core::util::sha256_hex(token.as_bytes())).then_some(name)
}

pub fn save_display_name(token: &str, name: Option<&str>) {
    let Ok(entry) = keyring::Entry::new(SERVICE, PROFILE) else {
        return;
    };
    if let Some(name) = name {
        let binding = zheye_core::util::sha256_hex(token.as_bytes());
        let value = serde_json::json!([binding, name]);
        let _ = entry.set_password(&value.to_string());
    } else {
        let _ = entry.delete_credential();
    }
}
