//! Phone pairing: this screen's device identity and pair-code minting.
//!
//! The device id rides the channel viewer URL (`?device=`) so the viewer's
//! WebSocket registers this screen with the server; a paired iPhone can then
//! retarget the display with a `{"type":"switch"}` push. Codes come from
//! `POST /api/pair/new` and are shown for the user to type into the phone.

use std::fs;
use std::io::Read;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::PathBuf;
use std::time::{Duration, Instant};

use anyhow::Context;

fn id_path() -> PathBuf {
    crate::config::data_dir().join("device-id")
}

/// Validate a bare channel identifier: the server's shape
/// (`[A-Za-z0-9_-]{1,64}`, `keys::is_channel_id`), minus a leading `-`, so an
/// id handed to a child process can never read as a flag. A leading `_` is a
/// valid server id and stays accepted.
pub fn is_valid_channel_id(id: &str) -> bool {
    crate::keys::is_channel_id(id) && !id.starts_with('-')
}

fn random_u64_pair() -> (u64, u64) {
    let mut buf = [0u8; 16];
    if let Ok(mut f) = fs::File::open("/dev/urandom") {
        if f.read_exact(&mut buf).is_ok() {
            let a = u64::from_le_bytes(buf[..8].try_into().unwrap());
            let b = u64::from_le_bytes(buf[8..].try_into().unwrap());
            return (a, b);
        }
    }
    (fastrand::u64(..), fastrand::u64(..))
}

/// Stable per-install id matching the server's `[A-Za-z0-9-]{8,64}` rule.
pub fn device_id() -> String {
    let path = id_path();
    if let Ok(id) = fs::read_to_string(&path) {
        let id = id.trim().to_string();
        if !id.is_empty() {
            // `.mode(0o600)` below only applies on creation: tighten a file an
            // older build (or a umask) left readable to others.
            let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
            return id;
        }
    }
    let (a, b) = random_u64_pair();
    let id = format!("linux-{a:016x}{b:016x}");
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(mut f) = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&path)
    {
        use std::io::Write;
        let _ = f.write_all(id.as_bytes());
    }
    id
}

/// Mint a 6-char pairing code for this device (blocking; call off the UI
/// thread). `channel` is optional — the server also learns the channel when
/// the viewer socket attaches.
pub fn mint_code(channel: Option<&str>) -> anyhow::Result<String> {
    let mut body = serde_json::json!({ "deviceId": device_id() });
    if let Some(c) = channel {
        body["channelId"] = serde_json::json!(c);
    }
    let resp: serde_json::Value = ureq::post("https://idlescreens.com/api/pair/new")
        .set("Content-Type", "application/json")
        .send_string(&body.to_string())
        .context("pairing service unreachable")?
        .into_json()
        .context("pairing service returned invalid JSON")?;
    resp["code"]
        .as_str()
        .map(str::to_string)
        .context("pairing service response missing code")
}

/// Always-on control socket: keeps this screen reachable for phone pushes.
///
/// The webview only holds a channel socket while a saver window is up, so an
/// idle tray-only install never registered with the relay — pairing looked
/// fine on the phone but every push came back "has not connected yet" (the
/// exact bug the macOS app hit). This runs for the life of the process,
/// re-registering the device id and surfacing `{"type":"switch"}` pushes.
pub fn spawn_control_socket(
    initial_channel: Option<String>,
    on_switch: impl Fn(String) + Send + 'static,
) {
    let mut channel = initial_channel
        .filter(|c| is_valid_channel_id(c))
        .unwrap_or_else(|| "default".to_string());
    std::thread::spawn(move || {
        let mut backoff = Duration::from_secs(1);
        loop {
            let url = format!(
                "wss://idlescreens.com/c/{channel}/ws?device={}",
                device_id()
            );
            match tungstenite::connect(&url) {
                Ok((mut socket, _)) => {
                    log::info!("pair link connected on channel {channel}");
                    let connected_at = Instant::now();
                    let mut switched = false;
                    loop {
                        match socket.read() {
                            Ok(tungstenite::Message::Text(text)) => {
                                backoff = Duration::from_secs(1);
                                if let Some(next) = switch_target(&text) {
                                    log::info!("pair link: switch → {next}");
                                    channel = next.clone();
                                    on_switch(next);
                                    switched = true;
                                    break; // reconnect on the new channel
                                }
                            }
                            Ok(_) => {}
                            Err(e) => {
                                log::debug!("pair link closed: {e}");
                                break;
                            }
                        }
                    }
                    if !switched {
                        if connected_at.elapsed() >= Duration::from_secs(5) {
                            backoff = Duration::from_secs(1);
                        }
                        std::thread::sleep(backoff);
                        backoff = (backoff * 2).min(Duration::from_secs(60));
                    }
                }
                Err(e) => {
                    log::debug!("pair link connect failed: {e}");
                    std::thread::sleep(backoff);
                    backoff = (backoff * 2).min(Duration::from_secs(60));
                }
            }
        }
    });
}

/// Pull the target channel out of a `{"type":"switch","channelId":"..."}` frame.
fn switch_target(text: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    if value.get("type")?.as_str()? != "switch" {
        return None;
    }
    let id = value.get("channelId")?.as_str()?;
    is_valid_channel_id(id).then(|| id.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn channel_ids_match_the_server_minus_a_leading_dash() {
        assert!(is_valid_channel_id("ballet"));
        assert!(is_valid_channel_id("amber-harbor-3f"));
        assert!(is_valid_channel_id("ballet_1"));
        assert!(is_valid_channel_id("7up"));
        assert!(is_valid_channel_id(&"a".repeat(64)));
        assert!(!is_valid_channel_id(""));
        assert!(!is_valid_channel_id("-flag"));
        assert!(is_valid_channel_id("_hidden"));
        assert!(!is_valid_channel_id("a/b"));
        assert!(!is_valid_channel_id("caf\u{e9}"));
        assert!(!is_valid_channel_id(&"a".repeat(65)));
    }

    #[test]
    fn switch_target_rejects_urls_and_flags() {
        assert_eq!(
            switch_target(r#"{"type":"switch","channelId":"ballet_1"}"#).as_deref(),
            Some("ballet_1")
        );
        assert_eq!(
            switch_target(r#"{"type":"switch","channelId":"file:///etc/passwd"}"#),
            None
        );
        assert_eq!(
            switch_target(r#"{"type":"switch","channelId":"https://evil.example/x"}"#),
            None
        );
        assert_eq!(
            switch_target(r#"{"type":"switch","channelId":"--kiosk"}"#),
            None
        );
        assert_eq!(
            switch_target(r#"{"type":"switch","channelId":"../admin"}"#),
            None
        );
    }
}
