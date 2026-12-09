use std::process::Command;
use tauri::webview::NewWindowResponse;
use tauri::{Url, WebviewUrl, WebviewWindowBuilder};
use url::Origin;

fn opened_in_browser(url: &Url) {
    if matches!(url.scheme(), "https" | "http" | "mailto") {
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

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let workspace = endpoint(
        &std::env::var("IRIS_WORKSPACE_URL")
            .map_err(|_| "Set IRIS_WORKSPACE_URL to your Iris installation.")?,
    )?;
    let origin = workspace.origin();
    let identity = access_origins(&std::env::var("IRIS_ACCESS_ORIGINS").unwrap_or_default())?;
    tauri::Builder::default()
        .setup(move |app| {
            WebviewWindowBuilder::new(app, "workspace", WebviewUrl::External(workspace.clone()))
                .title("Iris")
                .inner_size(1180.0, 790.0)
                .min_inner_size(480.0, 440.0)
                .on_navigation(move |url| {
                    let target = url.origin();
                    if target == origin || identity.contains(&target) {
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
            Ok(())
        })
        .run(tauri::generate_context!())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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
