use std::os::unix::ffi::OsStrExt;
use std::path::Path;
use std::rc::Rc;

use gtk4::gdk;
use gtk4::gio;
use gtk4::prelude::*;
use webkit6::prelude::*;
use webkit6::{NavigationPolicyDecision, PolicyDecisionType};

use crate::config::Mode;
use crate::state::AppState;

const QUIT_URI: &str = "idle-screens://quit";

/// Build a webview showing the session URL, wired for fade-in, crash recovery,
/// and channel→bundled fallback.
pub fn build(state: &Rc<AppState>) -> webkit6::WebView {
    // A channel page gets a throwaway session, like the Mac's `.nonPersistent()`
    // store: the key seeded below must live only in its 0600 key file, never in
    // WebKit's on-disk localStorage, and removing that file must stop the
    // screen from presenting it on the next run (keys.rs).
    let view = if matches!(state.settings.mode, Mode::Channel(_)) {
        webkit6::WebView::builder()
            .network_session(&webkit6::NetworkSession::new_ephemeral())
            .build()
    } else {
        webkit6::WebView::new()
    };

    // Black before first paint — never a white flash.
    view.set_background_color(&gdk::RGBA::new(0.0, 0.0, 0.0, 1.0));
    if let Some(settings) = webkit6::prelude::WebViewExt::settings(&view) {
        settings.set_enable_webgl(true);
        settings.set_media_playback_requires_user_gesture(false);
        // Bundled mode loads file://; allow sibling assets under the web root
        // without disabling the Same-Origin Policy (never universal file access).
        settings.set_allow_file_access_from_file_urls(true);
        settings.set_allow_universal_access_from_file_urls(false);
    }

    // A screensaver has no right-click menu.
    view.connect_context_menu(|_, _, _| true);

    // Unified navigation policy across all modes:
    //  1. Re-seed private-channel keys on same-origin channel navigations.
    //  2. Handle `idle-screens://quit` in windowed/kiosk modes.
    //  3. Block arbitrary cross-origin or `file://` navigations outside the
    //     active channel origin or the bundled web root.
    let allowed_origin = match &state.settings.mode {
        Mode::Channel(channel_url) => crate::keys::origin(channel_url),
        Mode::Savers => None,
    };
    let keys_dir = crate::keys::keys_dir(&crate::config::config_dir());
    if let Some(ref origin) = allowed_origin {
        seed_key(&view, &state.current_url(), origin, &keys_dir);
    }
    // The bundled web root, canonical, so the per-navigation check compares
    // resolved paths. No root (or one that does not exist) allows no file://.
    let bundled_root = state
        .web_root
        .borrow()
        .as_deref()
        .and_then(|root| std::fs::canonicalize(root).ok());
    let allow_quit = state.settings.windowed || state.settings.kiosk;
    let policy_state = state.clone();
    view.connect_decide_policy(move |view, decision, decision_type| {
        if decision_type == PolicyDecisionType::NewWindowAction {
            decision.ignore();
            return true;
        }
        if decision_type != PolicyDecisionType::NavigationAction {
            decision.use_();
            return false;
        }
        let Some(uri) = decision
            .downcast_ref::<NavigationPolicyDecision>()
            .and_then(|nav| nav.navigation_action())
            .and_then(|action| action.request())
            .and_then(|req| req.uri())
        else {
            decision.ignore();
            return true;
        };
        let uri_str = uri.as_str();
        if uri_str == "about:blank" {
            decision.use_();
            return true;
        }
        if allow_quit && uri_str.starts_with(QUIT_URI) {
            decision.ignore();
            policy_state.begin_shutdown();
            return true;
        }
        if bundled_root
            .as_deref()
            .is_some_and(|root| is_bundled_file(uri_str, root))
        {
            decision.use_();
            return true;
        }
        if let Some(ref origin) = allowed_origin {
            if crate::keys::origin(uri_str).as_deref() == Some(origin.as_str()) {
                seed_key(view, uri_str, origin, &keys_dir);
                decision.use_();
                return true;
            }
        }
        log::warn!("blocked navigation to disallowed URI: {uri_str}");
        decision.ignore();
        true
    });

    // Web content process died → reload (Mac watchdog parity).
    let crash_state = state.clone();
    view.connect_web_process_terminated(move |view, reason| {
        log::warn!("web process terminated ({reason:?}); reloading");
        view.load_uri(&crash_state.current_url());
    });

    // Channel load failed → flip EVERY window to the bundled engine (global,
    // like the Mac channelFallback). file:// failures never trigger it.
    let fail_state = state.clone();
    view.connect_load_failed(move |_, _, failing_uri, error| {
        let is_channel = matches!(fail_state.settings.mode, Mode::Channel(_));
        if is_channel && !failing_uri.starts_with("file://") && !fail_state.channel_fell_back.get()
        {
            fail_state.channel_fell_back.set(true);
            log::warn!("channel load failed ({error}); falling back to bundled savers");
            let url = fail_state.bundled_url();
            for v in fail_state.webviews.borrow().iter() {
                v.load_uri(&url);
            }
        } else {
            log::warn!("load failed for {failing_uri}: {error}");
        }
        true
    });

    // Fade the containing window in once the page has actually rendered.
    let fade_state = state.clone();
    view.connect_load_changed(move |view, event| {
        if event == webkit6::LoadEvent::Finished {
            log::info!("loaded: {}", view.uri().unwrap_or_default());
            if let Some(win) = view
                .root()
                .and_then(|r| r.downcast::<gtk4::ApplicationWindow>().ok())
            {
                crate::windows::fade_in(&win, fade_state.settings.fade_ms, &fade_state);
            }
            // Windowed dev: focus the webview so ←/→ reach the page.
            if fade_state.settings.windowed {
                view.grab_focus();
            }
        }
    });

    view.load_uri(&state.current_url());
    view
}

/// Is `uri` a `file:///…` URI for something that exists inside `root` (which
/// must already be canonical)? The path is percent-decoded, then canonicalized
/// (resolving `..`, `.` and symlinks; a missing file fails), and compared by
/// path component — so no spelling of a path outside the bundle passes.
fn is_bundled_file(uri: &str, root: &Path) -> bool {
    let Some(rest) = uri
        .get(..7)
        .filter(|scheme| scheme.eq_ignore_ascii_case("file://"))
        .and_then(|_| uri.get(7..))
    else {
        return false;
    };
    // Empty authority only: the bundled URL never names a host.
    if !rest.starts_with('/') {
        return false;
    }
    // The bundled URL carries `?seed=…`; a literal `?` or `#` in a file name
    // is percent-encoded, so the first raw one ends the path.
    let encoded = rest.split(['?', '#']).next().unwrap_or_default();
    let decoded: Vec<u8> = percent_encoding::percent_decode_str(encoded).collect();
    let path = Path::new(std::ffi::OsStr::from_bytes(&decoded));
    std::fs::canonicalize(path).is_ok_and(|resolved| resolved.starts_with(root))
}

/// Replace the page-start script with the seed for `url`'s channel, or none.
fn seed_key(view: &webkit6::WebView, url: &str, origin: &str, keys_dir: &std::path::Path) {
    let Some(manager) = view.user_content_manager() else {
        return;
    };
    manager.remove_all_scripts();
    if let Some(source) =
        crate::keys::seed_script(url, origin, |id| crate::keys::load(keys_dir, id))
    {
        manager.add_script(&webkit6::UserScript::new(
            &source,
            webkit6::UserContentInjectedFrames::TopFrame,
            webkit6::UserScriptInjectionTime::Start,
            &[],
            &[],
        ));
    }
}

/// One-way native→JS bridge (the web bundle exposes `window.__idleScreensMac`).
#[allow(dead_code)] // used by future browse/toast features
pub fn set_saver(view: &webkit6::WebView, id: &str) {
    eval(
        view,
        &format!(
            "window.__idleScreensMac && window.__idleScreensMac.setSaver({})",
            serde_json::to_string(id).expect("string serializes")
        ),
    );
}

#[allow(dead_code)]
pub fn eval(view: &webkit6::WebView, js: &str) {
    view.evaluate_javascript(js, None, None, None::<&gio::Cancellable>, |_| {});
}

#[cfg(test)]
mod tests {
    use super::is_bundled_file;

    #[test]
    fn bundled_file_must_resolve_inside_the_web_root() {
        let base = std::env::temp_dir().join(format!("isw-webview-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let root = base.join("web root");
        std::fs::create_dir_all(root.join("assets")).unwrap();
        std::fs::write(root.join("index.html"), "").unwrap();
        std::fs::write(root.join("assets/main.js"), "").unwrap();
        std::fs::write(base.join("secret.txt"), "").unwrap();
        std::os::unix::fs::symlink(base.join("secret.txt"), root.join("link.txt")).unwrap();
        let root = std::fs::canonicalize(&root).unwrap();
        let dir = root.display().to_string().replace(' ', "%20");
        let url = |p: &str| format!("file://{dir}{p}");

        assert!(is_bundled_file(&url("/index.html?seed=42&browse=0"), &root));
        assert!(is_bundled_file(&url("/assets/main.js#x"), &root));
        assert!(is_bundled_file(&url("/assets/../index.html"), &root));
        assert!(is_bundled_file(&format!("FILE://{dir}/index.html"), &root));

        assert!(!is_bundled_file(&url("/../secret.txt"), &root));
        assert!(!is_bundled_file(&url("/%2e%2e/secret.txt"), &root));
        assert!(!is_bundled_file(
            &url("/assets/..%2f..%2fsecret.txt"),
            &root
        ));
        assert!(!is_bundled_file(&url("/link.txt"), &root));
        assert!(!is_bundled_file(&url("/missing.html"), &root));
        assert!(!is_bundled_file(
            &format!("file://evil.example{dir}/index.html"),
            &root
        ));
        assert!(!is_bundled_file("file:///etc/passwd", &root));
        assert!(!is_bundled_file(
            "https://idlescreens.com/index.html",
            &root
        ));
        assert!(!is_bundled_file("file:", &root));

        let _ = std::fs::remove_dir_all(&base);
    }
}
