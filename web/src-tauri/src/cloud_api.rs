//! Hosted Cloud JSON API only. Never turn the WebView into an arbitrary HTTP proxy.
use reqwest::{header, Client, Method, Url};
use std::sync::LazyLock;
use std::time::Duration;

static CLIENT: LazyLock<Result<Client, reqwest::Error>> = LazyLock::new(|| {
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .build()
});

#[derive(serde::Serialize)]
pub(crate) struct CloudResponse {
    status: u16,
    body: String,
}

fn endpoint(input: &str) -> Result<Url, String> {
    let url = Url::parse(input).map_err(|_| "Invalid Cloud URL")?;
    if url.scheme() != "https"
        || !matches!(
            url.host_str(),
            Some("api.cowiki.app" | "api-test.cowiki.app")
        )
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || !url.path().starts_with("/api/")
    {
        return Err("Not a hosted CoWiki API endpoint".into());
    }
    Ok(url)
}

#[tauri::command]
pub(crate) async fn cloud_api_request(
    url: String,
    method: String,
    authorization: Option<String>,
    body: Option<String>,
) -> Result<CloudResponse, String> {
    let url = endpoint(&url)?;
    let method = match method.as_str() {
        "GET" => Method::GET,
        "POST" => Method::POST,
        "PATCH" => Method::PATCH,
        "DELETE" => Method::DELETE,
        _ => return Err("Unsupported Cloud method".into()),
    };
    let client = CLIENT
        .as_ref()
        .map_err(|_| "Could not initialize Cloud networking")?;
    let mut request = client
        .request(method, url)
        .header(header::ACCEPT, "application/json");
    if let Some(auth) = authorization {
        let token = auth
            .strip_prefix("Bearer ")
            .ok_or("Expected Cloud bearer token")?;
        request = request.bearer_auth(token);
    }
    if let Some(json) = body {
        request = request
            .header(header::CONTENT_TYPE, "application/json")
            .body(json);
    }
    // The URL can contain a private invitation. Keep it out of transport errors.
    let response = request
        .send()
        .await
        .map_err(|e| e.without_url().to_string())?;
    let status = response.status().as_u16();
    let body = response
        .text()
        .await
        .map_err(|e| e.without_url().to_string())?;
    Ok(CloudResponse { status, body })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restricts_native_transport_to_hosted_cloud_api() {
        for url in [
            "https://api.cowiki.app/api/notifications",
            "https://api-test.cowiki.app/api/spaces/abc/comments?path=a%2Fb.md",
        ] {
            assert_eq!(endpoint(url).unwrap().as_str(), url);
        }
        for url in [
            "http://api.cowiki.app/api/me",
            "https://api.cowiki.app.example.com/api/me",
            "https://user@api.cowiki.app/api/me",
            "https://api.cowiki.app:8765/api/me",
            "https://api.cowiki.app/api/../git/repo",
            "https://127.0.0.1/api/me",
        ] {
            assert!(endpoint(url).is_err());
        }
    }

    #[test]
    #[ignore = "requires network access to hosted Cloud; sends no credentials"]
    fn hosted_cloud_returns_authentication_status_instead_of_a_cors_error() {
        tauri::async_runtime::block_on(async {
            for path in [
                "notifications",
                "spaces/00000000-0000-4000-8000-000000000000/members",
            ] {
                let response = cloud_api_request(
                    format!("https://api.cowiki.app/api/{path}"),
                    "GET".into(),
                    None,
                    None,
                )
                .await
                .unwrap();
                assert_eq!(response.status, 401);
                assert!(serde_json::from_str::<serde_json::Value>(&response.body).is_ok());
            }
        });
    }
}
