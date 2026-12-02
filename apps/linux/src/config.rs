use std::path::PathBuf;

use anyhow::Context;
use serde::Deserialize;

use crate::cli::Cli;

pub const DEFAULT_APP_ID: &str = "com.idlescreens.wayland";
pub const DEFAULT_UPDATE_BASE: &str = "https://idlescreens.com/mac/";
pub const CHANNEL_BASE: &str = "https://idlescreens.com/channel/";

/// Raw TOML shape — every key optional so a partial (or absent) file is fine.
#[derive(Deserialize, Default, Debug)]
#[serde(deny_unknown_fields)]
struct FileConfig {
    mode: Option<String>,
    channel: Option<String>,
    saver: Option<String>,
    cycle_minutes: Option<i64>,
    brightness: Option<f64>,
    hints: Option<bool>,
    inhibit: Option<bool>,
    fade_ms: Option<u64>,
    kiosk: Option<bool>,
    app_id: Option<String>,
    #[serde(default)]
    webkit: WebkitConfig,
    #[serde(default)]
    update: UpdateConfig,
}

#[derive(Deserialize, Default, Debug)]
#[serde(deny_unknown_fields)]
struct WebkitConfig {
    disable_dmabuf: Option<String>,
    max_backend: Option<String>,
}

#[derive(Deserialize, Default, Debug)]
#[serde(deny_unknown_fields)]
struct UpdateConfig {
    check: Option<String>,
    base_url: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Mode {
    /// Bundled offline saver engine (file:// web bundle).
    Savers,
    /// Live channel viewer (remote URL, WebSocket-steered).
    Channel(String),
}

#[derive(Clone, Debug, PartialEq)]
pub enum DmabufPolicy {
    Auto,
    Always,
    Never,
}

/// Fully-resolved settings. Precedence: CLI flag > config file > default.
#[derive(Clone, Debug)]
pub struct Settings {
    pub mode: Mode,
    pub saver: Option<String>,
    pub cycle_minutes: i64,
    pub brightness: f64,
    pub hints: bool,
    pub inhibit: bool,
    pub fade_ms: u64,
    pub windowed: bool,
    pub kiosk: bool,
    pub output: Option<String>,
    pub web_root_override: Option<PathBuf>,
    pub seed: Option<u32>,
    pub dmabuf: DmabufPolicy,
    /// Ceiling handed to the host page as `?maxBackend=`; None trusts the browser.
    pub backend_ceiling: Option<String>,
    pub update_on_launch: bool,
    pub update_base_url: String,
    pub app_id: String,
}

/// The config file a run reads: `--config` if given, else the default path.
pub fn config_path(cli: &Cli) -> PathBuf {
    cli.config
        .clone()
        .unwrap_or_else(|| config_dir().join("config.toml"))
}

impl Settings {
    pub fn load(cli: &Cli) -> anyhow::Result<Self> {
        let path = config_path(cli);
        let file: FileConfig = match std::fs::read_to_string(&path) {
            Ok(text) => {
                toml::from_str(&text).with_context(|| format!("parsing {}", path.display()))?
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => FileConfig::default(),
            Err(e) => return Err(e).with_context(|| format!("reading {}", path.display())),
        };
        Ok(Self::merge(cli, file))
    }

    fn merge(cli: &Cli, file: FileConfig) -> Self {
        if let Some(m) = &file.mode {
            if m != "savers" && m != "channel" {
                log::warn!("config: unrecognized mode {m:?} (expected \"savers\" | \"channel\"); defaulting to \"savers\"");
            }
        }
        // An explicit `--saver` asks for the bundled engine, so it has to be able
        // to override a config that selects channel mode -- otherwise the flag is
        // silently ignored and the channel streams instead, breaking the config
        // file's own contract that CLI flags win. `--channel` still takes
        // precedence over `--saver` when both are passed.
        let channel_choice = cli.channel.clone().or_else(|| {
            if cli.saver.is_some() {
                return None;
            }
            if file.mode.as_deref() == Some("channel") {
                file.channel.clone().filter(|c| !c.is_empty())
            } else {
                None
            }
        });
        let mode = match channel_choice {
            Some(c) => Mode::Channel(resolve_channel_url(&c)),
            None => Mode::Savers,
        };

        // Ceiling on what the host page may attempt. Resolved HERE, once, rather
        // than inside the URL builder: probing /proc/device-tree from there made
        // bundled_url_for() hardware-dependent, so its exact-URL tests passed on
        // an ACPI arm64 CI runner and would have failed on an actual Pi.
        let backend_ceiling = match file.webkit.max_backend.as_deref() {
            Some("never") => None,
            Some("auto") | None => crate::platform::backend_ceiling().map(str::to_string),
            Some(v @ ("css" | "canvas2d" | "webgl2" | "webgpu")) => Some(v.to_string()),
            Some(v) => {
                log::warn!(
                    "config: unrecognized webkit.max_backend {v:?} (expected \"auto\" | \"never\" | a backend name); defaulting to \"auto\""
                );
                crate::platform::backend_ceiling().map(str::to_string)
            }
        };

        let dmabuf = match file.webkit.disable_dmabuf.as_deref() {
            Some("always") => DmabufPolicy::Always,
            Some("never") => DmabufPolicy::Never,
            Some("auto") | None => DmabufPolicy::Auto,
            Some(v) => {
                log::warn!("config: unrecognized webkit.disable_dmabuf {v:?} (expected \"auto\" | \"always\" | \"never\"); defaulting to \"auto\"");
                DmabufPolicy::Auto
            }
        };

        let brightness = cli
            .brightness
            .or(file.brightness)
            .unwrap_or(1.0)
            .clamp(0.1, 1.0);

        // "launch" (the default) checks at startup; "never" disables it. A typo
        // warns and falls back to the default rather than silently disabling
        // updates (which a bare `!= "launch"` comparison would do).
        let check_enabled = match file.update.check.as_deref() {
            Some("never") => false,
            Some("launch") | None => true,
            Some(other) => {
                log::warn!("config: unrecognized update.check {other:?} (expected \"launch\" | \"never\"); defaulting to \"launch\"");
                true
            }
        };

        Settings {
            mode,
            saver: cli
                .saver
                .clone()
                .or_else(|| file.saver.clone().filter(|s| !s.is_empty())),
            cycle_minutes: cli.cycle.or(file.cycle_minutes).unwrap_or(10),
            brightness,
            hints: file.hints.unwrap_or(true),
            inhibit: cli.inhibit || file.inhibit.unwrap_or(false),
            fade_ms: file.fade_ms.unwrap_or(900),
            windowed: cli.windowed,
            kiosk: cli.kiosk || file.kiosk.unwrap_or(false),
            output: cli.output.clone(),
            web_root_override: cli.web_root.clone(),
            seed: cli.seed,
            dmabuf,
            backend_ceiling,
            update_on_launch: !cli.no_update_check && check_enabled,
            app_id: cli
                .app_id
                .clone()
                .or_else(|| file.app_id.clone().filter(|s| !s.is_empty()))
                .unwrap_or_else(|| DEFAULT_APP_ID.to_string()),
            update_base_url: with_trailing_slash(
                file.update
                    .base_url
                    .unwrap_or_else(|| DEFAULT_UPDATE_BASE.to_string()),
            ),
        }
    }
}

/// bundle.rs builds `{base}manifest.json` / `{base}{file.path}` by plain
/// concatenation; a base URL without a trailing slash would drop the '/'
/// separator and 404 on every fetch.
fn with_trailing_slash(mut url: String) -> String {
    if !url.ends_with('/') {
        url.push('/');
    }
    url
}

/// A channel value is either a bare id ("ballet") or a full URL passed through.
/// Bare ids get this screen's `device` id so a paired phone can retarget the
/// display; explicit URLs are the user's business and pass through untouched.
pub fn resolve_channel_url(channel: &str) -> String {
    let has_prefix = |prefix: &str| {
        channel
            .get(..prefix.len())
            .is_some_and(|head| head.eq_ignore_ascii_case(prefix))
    };
    if has_prefix("https://") || has_prefix("http://") {
        channel.to_string()
    } else if crate::pair::is_valid_channel_id(channel) {
        format!(
            "{CHANNEL_BASE}{channel}?device={}",
            crate::pair::device_id()
        )
    } else {
        log::warn!("rejecting unsafe channel value '{channel}'; falling back to default");
        format!("{CHANNEL_BASE}default?device={}", crate::pair::device_id())
    }
}

pub fn config_dir() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("idle-screens")
}

pub fn data_dir() -> PathBuf {
    dirs::data_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("idle-screens")
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::Parser;

    fn cli(args: &[&str]) -> Cli {
        Cli::parse_from(std::iter::once("idle-screens-wayland").chain(args.iter().copied()))
    }

    /// The Omarchy launcher passes `--app-id org.omarchy.screensaver` because
    /// the Quickshell idle service cancels the idle cycle (and so never locks)
    /// when it cannot see a window of that class. A user's config file may set
    /// it too, and an explicit flag has to win over both.
    #[test]
    fn app_id_defaults_and_is_overridable() {
        let default = Settings::merge(&cli(&[]), FileConfig::default());
        assert_eq!(default.app_id, DEFAULT_APP_ID);

        let from_file = || FileConfig {
            app_id: Some("org.omarchy.screensaver".into()),
            ..Default::default()
        };
        let s = Settings::merge(&cli(&[]), from_file());
        assert_eq!(s.app_id, "org.omarchy.screensaver");

        let s = Settings::merge(&cli(&["--app-id", "com.example.flag"]), from_file());
        assert_eq!(s.app_id, "com.example.flag");

        // An empty string in the file is treated as unset, not as an app-id.
        let blank = FileConfig {
            app_id: Some(String::new()),
            ..Default::default()
        };
        assert_eq!(Settings::merge(&cli(&[]), blank).app_id, DEFAULT_APP_ID);
    }

    #[test]
    fn defaults_to_savers_mode() {
        let s = Settings::merge(&cli(&[]), FileConfig::default());
        assert_eq!(s.mode, Mode::Savers);
        assert_eq!(s.cycle_minutes, 10);
        assert!(s.hints);
        assert!(!s.inhibit);
        assert_eq!(s.fade_ms, 900);
    }

    /// A resolved bare-id channel URL: the canonical channel path plus this
    /// screen's `device` id. The id is generated per machine, so tests assert
    /// its presence, not its value.
    fn is_channel_url(url: &str, channel: &str) -> bool {
        url.starts_with(&format!(
            "https://idlescreens.com/channel/{channel}?device="
        )) && url.len() > format!("https://idlescreens.com/channel/{channel}?device=").len()
    }

    #[test]
    fn cli_channel_overrides_config_mode() {
        let file: FileConfig = toml::from_str("mode = \"savers\"").unwrap();
        let s = Settings::merge(&cli(&["--channel", "ballet"]), file);
        // A bare id now carries this screen's device id so a paired phone can
        // retarget it, and that id is random per machine — assert the stable
        // parts rather than a literal URL.
        match s.mode {
            Mode::Channel(url) => assert!(
                is_channel_url(&url, "ballet"),
                "unexpected channel url: {url}"
            ),
            other => panic!("expected Mode::Channel, got {other:?}"),
        }
    }

    /// Regression: a config pinning channel mode used to swallow `--saver`
    /// entirely -- the flag parsed, was stored, and then never applied because
    /// mode had already resolved to Channel. Verified on Hyprland: `--saver
    /// warp` streamed the configured channel instead.
    #[test]
    fn cli_saver_overrides_config_channel_mode() {
        let file: FileConfig =
            toml::from_str("mode = \"channel\"\nchannel = \"fishtank\"").unwrap();
        let s = Settings::merge(&cli(&["--saver", "warp"]), file);
        assert_eq!(s.mode, Mode::Savers);
        assert_eq!(s.saver.as_deref(), Some("warp"));
    }

    /// `--channel` still wins when both are passed: the saver stays pinned for
    /// a later switch back to the bundled engine, but mode is Channel.
    #[test]
    fn cli_channel_beats_cli_saver() {
        let file: FileConfig = toml::from_str("").unwrap();
        let s = Settings::merge(&cli(&["--saver", "warp", "--channel", "ballet"]), file);
        match s.mode {
            Mode::Channel(url) => assert!(
                is_channel_url(&url, "ballet"),
                "unexpected channel url: {url}"
            ),
            other => panic!("expected Mode::Channel, got {other:?}"),
        }
        assert_eq!(s.saver.as_deref(), Some("warp"));
    }

    #[test]
    fn config_channel_mode_needs_channel_key() {
        let file: FileConfig = toml::from_str("mode = \"channel\"").unwrap();
        assert_eq!(Settings::merge(&cli(&[]), file).mode, Mode::Savers);
        let file: FileConfig = toml::from_str("mode = \"channel\"\nchannel = \"lobby\"").unwrap();
        match Settings::merge(&cli(&[]), file).mode {
            Mode::Channel(url) => assert!(
                is_channel_url(&url, "lobby"),
                "unexpected channel url: {url}"
            ),
            other => panic!("expected Mode::Channel, got {other:?}"),
        }
    }

    #[test]
    fn full_channel_url_passes_through() {
        assert_eq!(
            resolve_channel_url("https://example.com/x"),
            "https://example.com/x"
        );
        assert_eq!(
            resolve_channel_url("HTTPS://example.com/x"),
            "HTTPS://example.com/x"
        );
        assert_eq!(
            resolve_channel_url("Http://localhost:8787/channel/x"),
            "Http://localhost:8787/channel/x"
        );
        // Short and multi-byte input must not panic on the prefix slice.
        assert!(is_channel_url(&resolve_channel_url("ht"), "ht"));
        assert!(is_channel_url(
            &resolve_channel_url("h\u{e9}\u{e9}\u{e9}\u{e9}"),
            "default"
        ));
        let url = resolve_channel_url("ballet");
        assert!(
            is_channel_url(&url, "ballet"),
            "unexpected channel url: {url}"
        );
    }

    #[test]
    fn brightness_is_clamped() {
        let s = Settings::merge(&cli(&["--brightness", "0.01"]), FileConfig::default());
        assert!((s.brightness - 0.1).abs() < f64::EPSILON);
        let s = Settings::merge(&cli(&["--brightness", "5"]), FileConfig::default());
        assert!((s.brightness - 1.0).abs() < f64::EPSILON);
    }

    #[test]
    fn update_check_toggles() {
        let s = Settings::merge(&cli(&["--no-update-check"]), FileConfig::default());
        assert!(!s.update_on_launch);
        let file: FileConfig = toml::from_str("[update]\ncheck = \"never\"").unwrap();
        assert!(!Settings::merge(&cli(&[]), file).update_on_launch);
        let s = Settings::merge(&cli(&[]), FileConfig::default());
        assert!(s.update_on_launch);
    }

    #[test]
    fn update_base_url_always_ends_with_a_slash() {
        let s = Settings::merge(&cli(&[]), FileConfig::default());
        assert_eq!(s.update_base_url, DEFAULT_UPDATE_BASE);
        assert!(s.update_base_url.ends_with('/'));

        let file: FileConfig =
            toml::from_str("[update]\nbase_url = \"https://example.com/bundle\"").unwrap();
        let s = Settings::merge(&cli(&[]), file);
        assert_eq!(s.update_base_url, "https://example.com/bundle/");

        let file: FileConfig =
            toml::from_str("[update]\nbase_url = \"https://example.com/bundle/\"").unwrap();
        let s = Settings::merge(&cli(&[]), file);
        assert_eq!(s.update_base_url, "https://example.com/bundle/");
    }

    #[test]
    fn typo_d_enum_values_fall_back_to_their_safe_defaults() {
        // A misspelled value should never silently select unrelated behavior
        // (e.g. "launhc" disabling update checks) — it warns and defaults.
        let file: FileConfig = toml::from_str("mode = \"channe\"\nchannel = \"ballet\"").unwrap();
        assert_eq!(Settings::merge(&cli(&[]), file).mode, Mode::Savers);

        let file: FileConfig = toml::from_str("[webkit]\ndisable_dmabuf = \"alwyas\"").unwrap();
        assert_eq!(Settings::merge(&cli(&[]), file).dmabuf, DmabufPolicy::Auto);

        let file: FileConfig = toml::from_str("[update]\ncheck = \"launhc\"").unwrap();
        assert!(Settings::merge(&cli(&[]), file).update_on_launch);
    }
}
