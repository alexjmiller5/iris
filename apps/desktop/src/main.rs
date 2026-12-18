use std::process::Command;
use tauri::webview::NewWindowResponse;
use tauri::{PhysicalSize, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use url::Origin;

fn is_cloudflare_challenge(url: &Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some("challenges.cloudflare.com")
        && url.port().is_none()
        && url.path().starts_with("/cdn-cgi/challenge-platform/")
}

fn opens_in_browser(url: &Url) -> bool {
    matches!(url.scheme(), "https" | "http" | "mailto") && !is_cloudflare_challenge(url)
}

fn opened_in_browser(url: &Url) {
    if opens_in_browser(url) {
        if let Err(error) = Command::new("/usr/bin/open").arg(url.as_str()).spawn() {
            eprintln!("Could not open the link in your browser: {error}");
        }
    }
}

fn endpoint(raw: &str) -> Result<Url, Box<dyn std::error::Error>> {
    let url = Url::parse(raw)?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Configure Iris with an HTTPS workspace URL.".into());
    }
    Ok(url)
}

fn access_origins(raw: &str) -> Result<Vec<Origin>, Box<dyn std::error::Error>> {
    raw.split(',')
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| endpoint(value).map(|url| url.origin()))
        .collect()
}

/// Covers the screen's work area without macOS zoom, which animates.
fn fill_screen(window: &WebviewWindow) -> tauri::Result<()> {
    let Some(monitor) = window.current_monitor()?.or(window.primary_monitor()?) else {
        return Ok(());
    };
    let area = monitor.work_area();
    let (outer, inner) = (window.outer_size()?, window.inner_size()?);
    window.set_position(area.position)?;
    window.set_size(fill_size(area.size, outer, inner))?;
    Ok(())
}

/// The inner size whose frame (title bar and borders) exactly fills `area`.
fn fill_size(
    area: PhysicalSize<u32>,
    outer: PhysicalSize<u32>,
    inner: PhysicalSize<u32>,
) -> PhysicalSize<u32> {
    PhysicalSize::new(
        area.width
            .saturating_sub(outer.width.saturating_sub(inner.width)),
        area.height
            .saturating_sub(outer.height.saturating_sub(inner.height)),
    )
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let workspace = endpoint(
        &std::env::var("IRIS_WORKSPACE_URL")
            .map_err(|_| "Set IRIS_WORKSPACE_URL to your Iris installation.")?,
    )?;
    let origin = workspace.origin();
    let identity = access_origins(&std::env::var("IRIS_ACCESS_ORIGINS").unwrap_or_default())?;
    tauri::Builder::default()
        .setup(move |app| {
            let window = WebviewWindowBuilder::new(
                app,
                "workspace",
                WebviewUrl::External(workspace.clone()),
            )
            .title("Iris")
            .inner_size(1180.0, 790.0)
            // Shown only once it fills the screen, so it never visibly grows.
            .visible(false)
            .min_inner_size(480.0, 440.0)
            .on_navigation(move |url| {
                let target = url.origin();
                if target == origin || identity.contains(&target) || is_cloudflare_challenge(url) {
                    return true;
                }
                opened_in_browser(url);
                false
            })
            .on_new_window(|url, _| {
                opened_in_browser(&url);
                NewWindowResponse::Deny
            })
            .build()?;
            fill_screen(&window)?;
            window.show()?;
            Ok(())
        })
        .run(tauri::generate_context!())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filled_window_frame_matches_the_work_area() {
        let size = fill_size(
            PhysicalSize::new(2880, 1800),
            PhysicalSize::new(2360, 1636),
            PhysicalSize::new(2360, 1580),
        );
        assert_eq!(size, PhysicalSize::new(2880, 1744));
    }

    #[test]
    fn cloudflare_challenges_are_never_external_browser_links() {
        let challenge = endpoint("https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/g/turnstile/f/crashed_retry/flexible?lang=auto").unwrap();
        assert!(!opens_in_browser(&challenge));
        assert!(opens_in_browser(
            &endpoint("https://example.test/approval").unwrap()
        ));
        assert!(opens_in_browser(
            &endpoint(
                "https://challenges.cloudflare.com.example.test/cdn-cgi/challenge-platform/test"
            )
            .unwrap()
        ));
    }

    #[test]
    fn identity_redirects_allow_only_configured_https_origins() {
        let identity =
            access_origins("https://team.cloudflareaccess.com, https://dash.cloudflare.com")
                .unwrap();
        for allowed in [
            "https://team.cloudflareaccess.com/cdn-cgi/access/login",
            "https://dash.cloudflare.com/oauth2/auth",
        ] {
            assert!(identity.contains(&endpoint(allowed).unwrap().origin()));
        }
        let different_origin = endpoint("https://dash.cloudflare.com.example.test").unwrap();
        assert!(!identity.contains(&different_origin.origin()));
        assert!(access_origins("https://team.cloudflareaccess.com, http://invalid.test").is_err());
        assert!(access_origins("").unwrap().is_empty());
    }

    #[test]
    fn workspace_address_rejects_credentials_and_non_https_urls() {
        assert!(endpoint("https://iris.example.test/workspace").is_ok());
        for invalid in [
            "http://iris.example.test",
            "file:///tmp/workspace",
            "https://user:secret@iris.example.test",
        ] {
            assert!(endpoint(invalid).is_err());
        }
    }
}
