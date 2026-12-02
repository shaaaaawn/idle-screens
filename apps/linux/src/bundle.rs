//! Web-bundle resolution and refresh — a port of the Mac app's
//! BundleManager.swift. The server bundle at `<base_url>manifest.json` is the
//! same artifact the Mac app consumes.
//!
//! Resolution order: `--web-root` override → cache (if valid) → shipped.
//! Cache validity includes an anti-downgrade rule: a cached savers.json with
//! fewer savers than the shipped one is discarded, so a stale/broken server
//! bundle can never shrink the built-in set.

use std::path::{Path, PathBuf};

use anyhow::{bail, Context};
use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::config::{data_dir, Settings};

/// Shipped bundle location; overridable at build time and at runtime for dev.
/// Also the fallback when nothing is found, so errors name the canonical path.
const DEFAULT_SHIPPED: &str = "/usr/share/idle-screens/web";

/// System bundle locations, searched in order after the user-local one.
const SYSTEM_SHIPPED: &[&str] = &["/usr/local/share/idle-screens/web", DEFAULT_SHIPPED];

#[derive(Deserialize, Debug)]
struct Manifest {
    version: i64,
    files: Vec<ManifestFile>,
}

#[derive(Deserialize, Debug)]
struct ManifestFile {
    path: String,
    sha256: String,
}

/// Resolve the shipped bundle, preferring a user-local (`PREFIX=~/.local`,
/// no sudo) install over a packaged one.
///
/// This used to be a single hardcoded `/usr/share` path while `install.sh`
/// honored `PREFIX` for the bundle -- so a rootless install put the bundle
/// somewhere the binary never looked, and it silently rendered whatever stale
/// bundle a previous system install had left behind.
pub fn shipped_root() -> PathBuf {
    if let Ok(dir) = std::env::var("IDLE_SCREENS_WEB") {
        return PathBuf::from(dir);
    }
    if let Some(dir) = option_env!("IDLE_SCREENS_WEB_DIR") {
        return PathBuf::from(dir);
    }
    let candidates =
        std::iter::once(data_dir().join("web")).chain(SYSTEM_SHIPPED.iter().map(PathBuf::from));
    first_bundle(candidates, is_bundle_dir).unwrap_or_else(|| PathBuf::from(DEFAULT_SHIPPED))
}

/// First candidate that holds a bundle. Split out from `shipped_root` so the
/// search order is testable without touching the filesystem or $HOME.
fn first_bundle(
    candidates: impl IntoIterator<Item = PathBuf>,
    is_bundle: impl Fn(&Path) -> bool,
) -> Option<PathBuf> {
    candidates.into_iter().find(|p| is_bundle(p))
}

/// A directory is a bundle if it has the two files every session loads.
fn is_bundle_dir(dir: &Path) -> bool {
    dir.join("index.html").is_file() && dir.join("assets/main.js").is_file()
}

fn cache_root() -> PathBuf {
    data_dir().join("web-cache")
}

fn version_file() -> PathBuf {
    data_dir().join("web-cache.version")
}

fn cached_version() -> i64 {
    std::fs::read_to_string(version_file())
        .ok()
        .and_then(|s| s.trim().parse().ok())
        .unwrap_or(0)
}

/// Resolve the web root the session should load from.
pub fn resolve_web_root(settings: &Settings) -> PathBuf {
    if let Some(root) = &settings.web_root_override {
        return root.clone();
    }
    let shipped = shipped_root();
    let cache = cache_root();
    if cache_is_valid(&cache, &shipped) {
        log::info!(
            "using cached bundle v{} at {}",
            cached_version(),
            cache.display()
        );
        cache
    } else {
        shipped
    }
}

fn cache_is_valid(cache: &Path, shipped: &Path) -> bool {
    if !is_bundle_dir(cache) {
        return false;
    }
    // Anti-downgrade: never accept a cache with fewer savers than shipped.
    let cached = saver_count(&cache.join("savers.json"));
    let shipped_count = saver_count(&shipped.join("savers.json"));
    match (cached, shipped_count) {
        (Some(c), Some(s)) => c >= s,
        (Some(_), None) => true, // no shipped catalog to compare against
        _ => false,
    }
}

/// One entry from the bundle's `savers.json`, for the tray's saver picker.
#[derive(Clone)]
pub struct SaverEntry {
    pub id: String,
    pub label: String,
}

/// Savers the resolved bundle ships. Empty when the catalog is missing or
/// unreadable -- the tray just shows no picker rather than failing to start.
pub fn saver_list(settings: &Settings) -> Vec<SaverEntry> {
    let path = resolve_web_root(settings).join("savers.json");
    let Ok(text) = std::fs::read_to_string(&path) else {
        log::warn!("no saver catalog at {}", path.display());
        return Vec::new();
    };
    let parsed: serde_json::Value = match serde_json::from_str(&text) {
        Ok(v) => v,
        Err(e) => {
            log::warn!("unreadable saver catalog {}: {e}", path.display());
            return Vec::new();
        }
    };
    parsed
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let id = item.get("id")?.as_str()?.to_string();
                    let label = item
                        .get("label")
                        .and_then(|l| l.as_str())
                        .unwrap_or(&id)
                        .to_string();
                    Some(SaverEntry { id, label })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn saver_count(path: &Path) -> Option<usize> {
    let text = std::fs::read_to_string(path).ok()?;
    let parsed: serde_json::Value = serde_json::from_str(&text).ok()?;
    Some(parsed.as_array()?.len())
}

/// Reject absolute paths and any `..` traversal (straight Swift port).
pub fn is_safe_manifest_path(path: &str) -> bool {
    if path.is_empty() || path.starts_with('/') || path.starts_with('\\') {
        return false;
    }
    !path
        .split(['/', '\\'])
        .any(|segment| segment == ".." || segment.is_empty())
}

/// Max bytes accepted per downloaded bundle file (defends against unbounded OOM).
const MAX_DOWNLOAD_BYTES: u64 = 32 * 1024 * 1024;
/// Max bytes accepted across one whole bundle download.
const MAX_TOTAL_DOWNLOAD_BYTES: u64 = 256 * 1024 * 1024;
/// Max files one manifest may list.
const MAX_MANIFEST_FILES: usize = 2_000;

/// `https` anywhere; plain `http` only to this machine (`localhost` or
/// `127.0.0.1`, any port) for dev. The authority is parsed, not prefix-matched,
/// so `http://localhost:80@evil.example/` (userinfo) is refused.
fn is_allowed_update_base(base: &str) -> bool {
    let Some((scheme, rest)) = base.split_once("://") else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if authority.is_empty() || authority.contains(['@', '\\']) {
        return false;
    }
    if scheme.eq_ignore_ascii_case("https") {
        return true;
    }
    if !scheme.eq_ignore_ascii_case("http") {
        return false;
    }
    let host = match authority.rsplit_once(':') {
        Some((host, port)) if !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) => host,
        Some(_) => return false,
        None => authority,
    };
    host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1"
}

/// Fetch + verify + install the latest bundle. Returns a human-readable outcome.
pub fn check_updates(settings: &Settings) -> anyhow::Result<String> {
    let base = &settings.update_base_url;
    if !is_allowed_update_base(base) {
        bail!("refusing non-HTTPS update base URL: {base}");
    }
    let manifest_url = format!("{base}manifest.json");
    let manifest: Manifest = serde_json::from_reader(std::io::Read::take(
        ureq::get(&manifest_url)
            .timeout(std::time::Duration::from_secs(10))
            .call()
            .with_context(|| format!("fetching {manifest_url}"))?
            .into_reader(),
        1024 * 1024,
    ))
    .context("parsing manifest.json")?;

    let current = cached_version();
    if manifest.version <= current {
        return Ok(format!(
            "up to date (server v{}, cached v{current})",
            manifest.version
        ));
    }

    // PID-scoped: the tray can spawn a `check-updates` process while a
    // separately running overlay's own launch-time check is also downloading,
    // so a shared fixed staging dir could have one process's download clobber
    // the other's.
    let staging = data_dir().join(format!("web-cache-staging-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir_all(&staging)?;

    let install = || -> anyhow::Result<()> {
        if manifest.files.len() > MAX_MANIFEST_FILES {
            bail!(
                "manifest lists {} files (max {MAX_MANIFEST_FILES})",
                manifest.files.len()
            );
        }
        let mut total: u64 = 0;
        for file in &manifest.files {
            if !is_safe_manifest_path(&file.path) {
                bail!("unsafe manifest path: {}", file.path);
            }
            let url = format!("{base}{}", file.path);
            // Read at most one byte past whichever cap is nearer, so either
            // overrun is detected without buffering the excess.
            let cap = MAX_DOWNLOAD_BYTES.min(MAX_TOTAL_DOWNLOAD_BYTES - total);
            let mut bytes = Vec::new();
            let mut limited = std::io::Read::take(
                ureq::get(&url)
                    .timeout(std::time::Duration::from_secs(30))
                    .call()
                    .with_context(|| format!("fetching {url}"))?
                    .into_reader(),
                cap + 1,
            );
            std::io::copy(&mut limited, &mut bytes)?;
            if bytes.len() as u64 > MAX_DOWNLOAD_BYTES {
                bail!(
                    "file {} exceeds max download size ({MAX_DOWNLOAD_BYTES} bytes)",
                    file.path
                );
            }
            total += bytes.len() as u64;
            if total > MAX_TOTAL_DOWNLOAD_BYTES {
                bail!("bundle exceeds max total download size ({MAX_TOTAL_DOWNLOAD_BYTES} bytes)");
            }
            let digest = hex(&Sha256::digest(&bytes));
            if digest != file.sha256.to_lowercase() {
                bail!("sha256 mismatch for {} ({digest})", file.path);
            }
            let dest = staging.join(&file.path);
            if let Some(parent) = dest.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::write(&dest, &bytes)?;
        }
        Ok(())
    };

    if let Err(e) = install() {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(e);
    }

    // Validate the staged bundle BEFORE touching the live cache (the
    // anti-downgrade rule applies to a fresh download too — a server bundle
    // with fewer savers gets discarded). Validating first means an invalid
    // download never disturbs the existing working cache, so there's nothing
    // to back up or restore.
    if !cache_is_valid(&staging, &shipped_root()) {
        let _ = std::fs::remove_dir_all(&staging);
        bail!("downloaded bundle failed validation (anti-downgrade); keeping current bundle");
    }

    // Swap into place. remove + rename on the same filesystem is effectively
    // atomic; if the rename somehow fails after the remove, the session falls
    // back to `shipped` next launch (rare — disk full / permissions).
    let cache = cache_root();
    let _ = std::fs::remove_dir_all(&cache);
    if let Err(e) = std::fs::rename(&staging, &cache).context("installing staged bundle") {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(e);
    }
    std::fs::write(version_file(), manifest.version.to_string())?;

    Ok(format!("updated to v{}", manifest.version))
}

/// Launch-time check: background thread, result applies next launch.
pub fn spawn_background_check(settings: &Settings) {
    let settings = settings.clone();
    std::thread::Builder::new()
        .name("bundle-check".into())
        .spawn(move || match check_updates(&settings) {
            Ok(msg) => log::info!("bundle check: {msg}"),
            Err(e) => log::warn!("bundle check failed: {e:#}"),
        })
        .ok();
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A user-local install must win over a packaged one, so `PREFIX=~/.local`
    /// is not silently overridden by a stale /usr bundle left by an older
    /// system install.
    #[test]
    fn user_local_bundle_wins_over_system() {
        let user = PathBuf::from("/home/u/.local/share/idle-screens/web");
        let candidates = vec![
            user.clone(),
            PathBuf::from("/usr/local/share/idle-screens/web"),
            PathBuf::from(DEFAULT_SHIPPED),
        ];
        let found = first_bundle(candidates, |_| true);
        assert_eq!(found, Some(user));
    }

    #[test]
    fn falls_through_to_the_first_system_bundle_that_exists() {
        let candidates = vec![
            PathBuf::from("/home/u/.local/share/idle-screens/web"),
            PathBuf::from("/usr/local/share/idle-screens/web"),
            PathBuf::from(DEFAULT_SHIPPED),
        ];
        let found = first_bundle(candidates, |p| p == Path::new(DEFAULT_SHIPPED));
        assert_eq!(found, Some(PathBuf::from(DEFAULT_SHIPPED)));
    }

    #[test]
    fn no_bundle_anywhere_is_none() {
        let candidates = vec![PathBuf::from("/nope")];
        assert_eq!(first_bundle(candidates, |_| false), None);
    }

    #[test]
    fn safe_paths() {
        assert!(is_safe_manifest_path("index.html"));
        assert!(is_safe_manifest_path("assets/main.js"));
        assert!(!is_safe_manifest_path("/etc/passwd"));
        assert!(!is_safe_manifest_path("../escape"));
        assert!(!is_safe_manifest_path("a/../b"));
        assert!(!is_safe_manifest_path("a//b"));
        assert!(!is_safe_manifest_path(""));
        assert!(!is_safe_manifest_path("\\windows"));
    }

    #[test]
    fn update_base_parses_the_authority() {
        assert!(is_allowed_update_base("https://idlescreens.com/linux/"));
        assert!(is_allowed_update_base("HTTPS://idlescreens.com/linux/"));
        assert!(is_allowed_update_base("https://idlescreens.com:8443/"));
        assert!(is_allowed_update_base("http://localhost:8787/linux/"));
        assert!(is_allowed_update_base("http://localhost/linux/"));
        assert!(is_allowed_update_base("HTTP://LOCALHOST:5177/"));
        assert!(is_allowed_update_base("http://127.0.0.1:8787/"));
        assert!(is_allowed_update_base("http://127.0.0.1/"));

        assert!(!is_allowed_update_base("http://localhost:80@evil.example/"));
        assert!(!is_allowed_update_base("https://user@idlescreens.com/"));
        assert!(!is_allowed_update_base("http://localhost.evil.example/"));
        assert!(!is_allowed_update_base("http://127.0.0.1.evil.example/"));
        assert!(!is_allowed_update_base("http://evil.example/"));
        assert!(!is_allowed_update_base("http://localhost:/"));
        assert!(!is_allowed_update_base("http://localhost:80x/"));
        assert!(!is_allowed_update_base("http://localhost\\@evil.example/"));
        assert!(!is_allowed_update_base("http://[::1]:8787/"));
        assert!(!is_allowed_update_base("https:///nohost"));
        assert!(!is_allowed_update_base("ftp://idlescreens.com/"));
        assert!(!is_allowed_update_base("file:///etc/"));
        assert!(!is_allowed_update_base("idlescreens.com/linux/"));
        assert!(!is_allowed_update_base(""));
    }

    #[test]
    fn hex_encodes_lowercase() {
        assert_eq!(hex(&[0xde, 0xad, 0x00]), "dead00");
    }

    #[test]
    fn manifest_parses() {
        let m: Manifest = serde_json::from_str(
            r#"{"version": 3, "files": [{"path": "index.html", "sha256": "AB"}]}"#,
        )
        .unwrap();
        assert_eq!(m.version, 3);
        assert_eq!(m.files.len(), 1);
    }

    #[test]
    fn saver_count_reads_arrays() {
        let dir = std::env::temp_dir().join(format!("isw-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("savers.json");
        std::fs::write(&p, r#"[{"id":"a"},{"id":"b"}]"#).unwrap();
        assert_eq!(saver_count(&p), Some(2));
        std::fs::write(&p, "not json").unwrap();
        assert_eq!(saver_count(&p), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
