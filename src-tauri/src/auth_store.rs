use std::sync::Mutex;

use keyring::{mock::MockCredential, Entry, Error};
use zheye_core::util::sha256_hex;

const SERVICE: &str = "cloud.zmzai.tome";
const ACCOUNT: &str = "pat";
const PROFILE: &str = "account-profile";

// The CLI still reads a raw PAT from the original item. The separate profile
// is bound to that PAT so a replaced credential cannot inherit another login.
// Earlier versions stored [binding, display_name] and have no Relay session.
#[derive(serde::Deserialize)]
struct Profile {
    binding: String,
    display_name: Option<String>,
    #[serde(default)]
    session: Option<String>,
}

struct LoginItems {
    pat: Entry,
    profile: Entry,
}

impl LoginItems {
    fn open() -> keyring::Result<Self> {
        // An explicit TOME_PAT isolates both reads and writes from the real
        // Keychain. An empty value starts the process signed out.
        if let Some(value) = std::env::var_os("TOME_PAT") {
            return Self::isolated(value.to_str().unwrap_or_default());
        }
        Ok(Self {
            pat: Entry::new(SERVICE, ACCOUNT)?,
            profile: Entry::new(SERVICE, PROFILE)?,
        })
    }

    fn isolated(token: &str) -> keyring::Result<Self> {
        let entry = || Entry::new_with_credential(Box::<MockCredential>::default());
        let items = Self {
            pat: entry(),
            profile: entry(),
        };
        if !token.trim().is_empty() {
            items.pat.set_password(token.trim())?;
        }
        Ok(items)
    }

    fn profile_for(&self, token: &str) -> Option<Profile> {
        let raw = self.profile.get_password().ok()?;
        let profile: Profile = serde_json::from_str(&raw).ok()?;
        (profile.binding == sha256_hex(token.as_bytes())).then_some(profile)
    }

    fn save(&self, token: &str, name: Option<&str>, session: &str) -> keyring::Result<()> {
        let profile = serde_json::json!([sha256_hex(token.as_bytes()), name, session]);
        self.replace(Some(token), Some(&profile.to_string()))
    }

    // The CLI-visible PAT is the commit point. Restore the old profile on a
    // failed second write. Even if restoration fails the binding rejects it.
    fn replace(&self, token: Option<&str>, profile: Option<&str>) -> keyring::Result<()> {
        let previous = match self.profile.get_password() {
            Ok(value) => Some(value),
            Err(Error::NoEntry) => None,
            Err(err) => return Err(err),
        };
        write_item(&self.profile, profile)?;
        if let Err(err) = write_item(&self.pat, token) {
            let _ = write_item(&self.profile, previous.as_deref());
            return Err(err);
        }
        Ok(())
    }
}

fn write_item(entry: &Entry, value: Option<&str>) -> keyring::Result<()> {
    if let Some(value) = value {
        return entry.set_password(value);
    }
    match entry.delete_credential() {
        Ok(()) | Err(Error::NoEntry) => Ok(()),
        Err(err) => Err(err),
    }
}

// Serialize updates to the two items, including reads during account changes.
fn with_login<T>(op: impl FnOnce(&LoginItems) -> keyring::Result<T>) -> Result<T, String> {
    static ITEMS: Mutex<Option<LoginItems>> = Mutex::new(None);
    let mut guard = ITEMS.lock().map_err(|_| "无法访问登录凭据")?;
    let items = match guard.as_ref() {
        Some(items) => items,
        None => guard.insert(LoginItems::open().map_err(|err| err.to_string())?),
    };
    op(items).map_err(|err| err.to_string())
}

pub fn load_pat() -> Option<String> {
    with_login(|items| items.pat.get_password())
        .ok()
        .filter(|value| !value.is_empty())
}

fn load_profile(token: &str) -> Option<Profile> {
    with_login(|items| Ok(items.profile_for(token)))
        .ok()
        .flatten()
}

pub fn load_display_name(token: &str) -> Option<String> {
    load_profile(token)?.display_name
}

pub fn load_session(token: &str) -> Option<String> {
    load_profile(token)?.session
}

pub fn save_login(token: &str, display_name: Option<&str>, session: &str) -> Result<(), String> {
    with_login(|items| items.save(token, display_name, session))
}

pub fn delete_pat() -> Result<(), String> {
    with_login(|items| items.replace(None, None))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn isolated_login_keeps_the_cli_pat_and_binds_the_session_until_logout() {
        let items = LoginItems::isolated("  ").unwrap();
        assert!(matches!(items.pat.get_password(), Err(Error::NoEntry)));
        items.save("pat1", None, "cookie1").unwrap();
        assert_eq!(items.pat.get_password().unwrap(), "pat1");
        let profile = items.profile_for("pat1").unwrap();
        assert_eq!(profile.session.as_deref(), Some("cookie1"));
        assert!(profile.display_name.is_none());
        assert!(items.profile_for("pat2").is_none());
        items.replace(None, None).unwrap();
        items.replace(None, None).unwrap();
        assert!(matches!(items.pat.get_password(), Err(Error::NoEntry)));
        assert!(matches!(items.profile.get_password(), Err(Error::NoEntry)));
    }

    #[test]
    fn previous_profiles_keep_the_name_without_a_relay_session() {
        let items = LoginItems::isolated(" pat1 ").unwrap();
        let previous = serde_json::json!([sha256_hex(b"pat1"), "青禾"]).to_string();
        items.profile.set_password(&previous).unwrap();
        let profile = items
            .profile_for(&items.pat.get_password().unwrap())
            .unwrap();
        assert_eq!(profile.display_name.as_deref(), Some("青禾"));
        assert!(profile.session.is_none());
    }

    #[test]
    fn failed_pat_write_rolls_back_the_profile() {
        let items = LoginItems::isolated("").unwrap();
        items.save("pat1", Some("青禾"), "cookie1").unwrap();
        items
            .pat
            .get_credential()
            .downcast_ref::<MockCredential>()
            .unwrap()
            .set_error(Error::NoEntry);
        assert!(items.save("pat2", Some("新账号"), "cookie2").is_err());
        assert_eq!(items.pat.get_password().unwrap(), "pat1");
        assert_eq!(
            items.profile_for("pat1").unwrap().session.as_deref(),
            Some("cookie1")
        );
        assert!(items.profile_for("pat2").is_none());
    }
}
