//! The Dropbox sign-in in the macOS Keychain, through the system `security` tool.
//!
//! macOS ties a Keychain item to the exact program that created it. Lemlio is ad
//! hoc signed, so every release is a different program: an item written directly
//! by one release could not be read, replaced or even removed by the next, and
//! had to be deleted by hand in Keychain Access. Items written through
//! `/usr/bin/security` belong to that tool instead, which stays the same across
//! updates. The value is passed on standard input, never as an argument.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use std::{
    io::Write,
    process::{Command, Output, Stdio},
    sync::{Mutex, Once},
};

const TOOL: &str = "/usr/bin/security";
const SERVICE: &str = "Lemlio.Dropbox.SignIn";
const ACCOUNT: &str = "oauth-tokens";
/// Written directly by 1.6.9 and earlier; only the release that wrote it can use it.
pub const OLD_SERVICE: &str = "Lemlio.Dropbox";
/// `security` exits with this when there is no such item.
const NOT_FOUND: i32 = 44;
/// `security -i` reads lines of at most 4096 characters.
const MAX_LINE: usize = 4000;

/// The value of this run, so status checks do not start a process every time.
static CACHE: Mutex<Option<String>> = Mutex::new(None);
static REMOVE_OLD: Once = Once::new();

fn set_cache(value: Option<&str>) {
    if let Ok(mut cache) = CACHE.lock() {
        *cache = value.map(str::to_string);
    }
}

/// The line given to `security -i`. Base64 needs no quoting.
fn save_line(value: &str) -> Result<String, String> {
    let line = format!(
        "add-generic-password -U -s {SERVICE} -a {ACCOUNT} -w {}\n",
        URL_SAFE_NO_PAD.encode(value)
    );
    if line.len() > MAX_LINE {
        return Err("The Dropbox connection is too long for the Keychain".into());
    }
    Ok(line)
}

/// `Ok(None)` when there is no item. The tool's own text is never reported.
fn parse_found(code: Option<i32>, stdout: &[u8]) -> Result<Option<String>, String> {
    match code {
        Some(0) => std::str::from_utf8(stdout)
            .ok()
            .and_then(|text| URL_SAFE_NO_PAD.decode(text.trim()).ok())
            .and_then(|bytes| String::from_utf8(bytes).ok())
            .map(Some)
            .ok_or_else(|| "Stored Dropbox connection is invalid; reconnect".into()),
        Some(NOT_FOUND) => Ok(None),
        _ => Err("Cannot read the Dropbox connection from the Keychain".into()),
    }
}

fn run(arguments: &[&str]) -> Result<Output, String> {
    Command::new(TOOL)
        .args(arguments)
        .stdin(Stdio::null())
        .output()
        .map_err(|_| "Cannot access the Keychain".to_string())
}
fn read() -> Result<Option<String>, String> {
    let output = run(&["find-generic-password", "-s", SERVICE, "-a", ACCOUNT, "-w"])?;
    parse_found(output.status.code(), &output.stdout)
}
fn remove(service: &str) -> Result<(), String> {
    match run(&["delete-generic-password", "-s", service, "-a", ACCOUNT])?
        .status
        .code()
    {
        Some(0 | NOT_FOUND) => Ok(()),
        _ => Err("Cannot remove the stored Dropbox connection".into()),
    }
}
/// Removing an item does not read it, so macOS does not ask for a password.
fn remove_old() {
    REMOVE_OLD.call_once(|| {
        let _ = remove(OLD_SERVICE);
    });
}

pub fn load() -> Result<Option<String>, String> {
    remove_old();
    if let Some(value) = CACHE.lock().ok().and_then(|cache| cache.clone()) {
        return Ok(Some(value));
    }
    let value = read()?;
    set_cache(value.as_deref());
    Ok(value)
}
pub fn save(value: &str) -> Result<(), String> {
    const FAILED: &str = "Cannot save the Dropbox connection in the Keychain";
    remove_old();
    if CACHE
        .lock()
        .is_ok_and(|cache| cache.as_deref() == Some(value))
    {
        return Ok(());
    }
    let line = save_line(value)?;
    let mut child = Command::new(TOOL)
        .arg("-i")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| FAILED)?;
    // Dropping the pipe ends the tool's input.
    let written = child
        .stdin
        .take()
        .is_some_and(|mut input| input.write_all(line.as_bytes()).is_ok());
    child.wait().map_err(|_| FAILED)?;
    // Interactive mode does not reliably report failures, so read the item back.
    if !written || read()?.as_deref() != Some(value) {
        set_cache(None);
        return Err(FAILED.into());
    }
    set_cache(Some(value));
    Ok(())
}
pub fn clear() -> Result<(), String> {
    remove_old();
    set_cache(None);
    remove(SERVICE)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn saved_values_survive_the_round_trip_without_quoting() {
        let value = r#"{"refresh_token":"a b'\"$x","app_key":"k"}"#;
        let line = save_line(value).unwrap();
        assert_eq!(line.matches('\n').count(), 1);
        let encoded = line.trim().rsplit(' ').next().unwrap();
        assert!(!line.contains("refresh_token"));
        let printed = format!("{encoded}\n");
        assert_eq!(
            parse_found(Some(0), printed.as_bytes()).unwrap().as_deref(),
            Some(value)
        );
        assert!(save_line(&"x".repeat(4000)).is_err());
    }
    #[test]
    fn a_missing_item_is_not_an_error_but_a_refusal_is() {
        assert_eq!(parse_found(Some(44), b"").unwrap(), None);
        assert!(parse_found(Some(128), b"").is_err());
        assert!(parse_found(None, b"").is_err());
        assert!(parse_found(Some(0), b"not base64!").is_err());
    }

    // The two halves of scripts/check-macos-keychain.sh. The script runs the
    // second one from a copy signed as a different program, like an update.
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore]
    fn keychain_first_release() {
        keyring::Entry::new(OLD_SERVICE, ACCOUNT)
            .unwrap()
            .set_password("old")
            .unwrap();
        // Written straight away: `save` would first remove the old item.
        REMOVE_OLD.call_once(|| {});
        save("first").unwrap();
        save("second").unwrap();
        assert_eq!(read().unwrap().as_deref(), Some("second"));
    }
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore]
    fn keychain_old_way_after_update() {
        let entry = keyring::Entry::new(OLD_SERVICE, ACCOUNT).unwrap();
        assert_eq!(entry.get_password().unwrap(), "old");
    }
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore]
    fn keychain_after_update() {
        assert_eq!(load().unwrap().as_deref(), Some("second"));
        let old = run(&["find-generic-password", "-s", OLD_SERVICE, "-a", ACCOUNT]).unwrap();
        assert_eq!(old.status.code(), Some(NOT_FOUND));
        save("third").unwrap();
        assert_eq!(read().unwrap().as_deref(), Some("third"));
        clear().unwrap();
        assert_eq!(load().unwrap(), None);
    }
}
