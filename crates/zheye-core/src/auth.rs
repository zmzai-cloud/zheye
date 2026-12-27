use std::collections::HashMap;
use std::time::Duration;

use base64::Engine as _;
use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use uuid::Uuid;

use crate::error::{Result, ZheyeError};
use crate::memory::response_error;

const CALLBACK_TIMEOUT_SECS: u64 = 240;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginResult {
    pub display_name: Option<String>,
    #[serde(skip)]
    pub token: String,
    /// Desktop SSO cookie value used by Relay. Memory accepts a separate PAT.
    #[serde(skip)]
    pub session: String,
    pub prefix: String,
    pub token_id: String,
    pub name: String,
}

pub fn generate_pkce() -> (String, String) {
    let mut bytes = [0u8; 32];
    bytes[..16].copy_from_slice(Uuid::new_v4().as_bytes());
    bytes[16..].copy_from_slice(Uuid::new_v4().as_bytes());
    let verifier = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes);
    let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .encode(Sha256::digest(verifier.as_bytes()));
    (verifier, challenge)
}

fn parse_query(query: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        let key = percent_encoding::percent_decode_str(key)
            .decode_utf8_lossy()
            .to_string();
        let value = percent_encoding::percent_decode_str(value)
            .decode_utf8_lossy()
            .to_string();
        out.insert(key, value);
    }
    out
}

fn callback_html(title: &str, message: &str) -> String {
    format!(
        "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>{title}</title>\
         <style>body{{font-family:-apple-system,sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#f5f1ea;color:#1f2023}}h1{{font-size:20px;font-weight:600}}p{{color:#6b6b6b;font-size:13px}}</style>\
         </head><body><main><h1>{title}</h1><p>{message}</p></main></body></html>"
    )
}

async fn account_name(http: &reqwest::Client, auth: &str, session: &str) -> Option<String> {
    let response = http
        .get(format!("{auth}/api/me"))
        .header("Cookie", format!("muzhi_session={session}"))
        .timeout(Duration::from_secs(3))
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?;
    let profile: serde_json::Value = response.json().await.ok()?;
    let name = profile.pointer("/user/name")?.as_str()?.trim();
    (!name.is_empty() && !name.chars().any(char::is_control)).then(|| name.to_owned())
}

/// Desktop PKCE login (same contract as ZMZAI Code):
/// browser → `auth/desktop?port&challenge` → local callback `?code=` →
/// `POST auth/api/desktop {action:"exchange"}` → session cookie →
/// `POST memory/api/tokens {name}` → PAT (stored in Keychain by the caller).
pub async fn login_pkce<F>(
    auth_base: &str,
    memory_base: &str,
    pat_name: &str,
    open_url: F,
) -> Result<LoginResult>
where
    F: FnOnce(&str),
{
    let (verifier, challenge) = generate_pkce();
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|err| ZheyeError::Network(format!("无法启动登录回调服务: {err}")))?;
    let port = listener
        .local_addr()
        .map_err(|err| ZheyeError::Network(err.to_string()))?
        .port();
    let auth = auth_base.trim_end_matches('/');
    let memory = memory_base.trim_end_matches('/');
    let url = format!("{auth}/desktop?port={port}&challenge={challenge}");
    open_url(&url);

    let http = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(CALLBACK_TIMEOUT_SECS);
    let code = loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            return Err(ZheyeError::Network("登录超时，请重试".to_string()));
        }
        let (mut stream, _) = match tokio::time::timeout(remaining, listener.accept()).await {
            Ok(Ok(pair)) => pair,
            Ok(Err(err)) => return Err(ZheyeError::Io(err)),
            Err(_) => return Err(ZheyeError::Network("登录超时，请重试".to_string())),
        };
        let mut buf = vec![0u8; 8192];
        let n = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut buf))
            .await
            .ok()
            .and_then(|r| r.ok())
            .unwrap_or(0);
        let request = String::from_utf8_lossy(&buf[..n]);
        let target = request
            .lines()
            .next()
            .and_then(|line| line.split_whitespace().nth(1))
            .unwrap_or("");
        let mut callback_code: Option<String> = None;
        let (status, body) = if let Some(query) = target.strip_prefix("/desktop/callback?") {
            let params = parse_query(query);
            if let Some(value) = params.get("code") {
                callback_code = Some(value.clone());
                (
                    "200 OK",
                    callback_html("登录完成", "可以关闭此页面，回到 折页 继续。"),
                )
            } else {
                (
                    "400 Bad Request",
                    callback_html("登录未完成", "授权已取消或回传参数不完整。"),
                )
            }
        } else {
            ("404 Not Found", callback_html("404", "Not found"))
        };
        let response = format!(
            "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let _ = stream.write_all(response.as_bytes()).await;
        let _ = stream.shutdown().await;
        if let Some(code) = callback_code {
            break code;
        }
    };

    let res = http
        .post(format!("{auth}/api/desktop"))
        .json(&serde_json::json!({
            "action": "exchange",
            "code": code,
            "verifier": verifier,
        }))
        .send()
        .await?;
    if !res.status().is_success() {
        return Err(response_error(res).await);
    }
    let cookies: Vec<String> = res
        .headers()
        .get_all("set-cookie")
        .iter()
        .filter_map(|value| value.to_str().ok().map(str::to_string))
        .collect();
    let session = cookies
        .iter()
        .find_map(|cookie| {
            cookie
                .split(';')
                .next()
                .and_then(|kv| kv.strip_prefix("muzhi_session="))
                .filter(|v| {
                    !v.is_empty()
                        && v.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"-._~".contains(&b))
                })
                .map(str::to_string)
        })
        .ok_or_else(|| ZheyeError::Http {
            status: 500,
            message: "登录响应缺少会话 cookie".to_string(),
        })?;

    let res = http
        .post(format!("{memory}/api/tokens"))
        .header("Cookie", format!("muzhi_session={session}"))
        .json(&serde_json::json!({ "name": pat_name }))
        .send()
        .await?;
    if !res.status().is_success() {
        return Err(response_error(res).await);
    }
    let value: serde_json::Value = res.json().await?;
    let token = value
        .get("token")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if !token.starts_with("zmk_") {
        return Err(ZheyeError::Http {
            status: 500,
            message: "令牌响应缺少有效 token".to_string(),
        });
    }
    Ok(LoginResult {
        display_name: account_name(&http, auth, &session).await,
        session,
        token,
        prefix: value
            .get("prefix")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        token_id: value
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        name: value
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or(pat_name)
            .to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn pkce_pair_matches_the_auth_contract() {
        let (verifier, challenge) = generate_pkce();
        assert_eq!(verifier.len(), 43);
        assert_eq!(challenge.len(), 43);
        let recomputed = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(Sha256::digest(verifier.as_bytes()));
        assert_eq!(recomputed, challenge);
        assert_ne!(generate_pkce().0, verifier);
    }

    #[test]
    fn parses_callback_query() {
        let query = parse_query("code=abc%2B123&x=1");
        assert_eq!(query.get("code").map(String::as_str), Some("abc+123"));
        assert_eq!(query.get("x").map(String::as_str), Some("1"));
    }

    async fn read_request(socket: &mut tokio::net::TcpStream) -> String {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 4096];
        loop {
            let read = socket.read(&mut chunk).await.unwrap();
            if read == 0 {
                break;
            }
            buf.extend_from_slice(&chunk[..read]);
            if let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n").map(|p| p + 4) {
                let head = String::from_utf8_lossy(&buf[..end]).to_ascii_lowercase();
                let length = head
                    .lines()
                    .find_map(|line| {
                        line.strip_prefix("content-length:")
                            .and_then(|v| v.trim().parse::<usize>().ok())
                    })
                    .unwrap_or(0);
                if buf.len() >= end + length {
                    break;
                }
            }
        }
        String::from_utf8_lossy(&buf).to_string()
    }

    fn http_response(status: &str, extra_headers: &str, body: &str) -> String {
        format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\n{extra_headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    }

    #[tokio::test]
    async fn pkce_login_exchanges_code_and_issues_a_pat() {
        let auth_listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let auth_port = auth_listener.local_addr().unwrap().port();
        let memory_listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let memory_port = memory_listener.local_addr().unwrap().port();

        let auth_task = tokio::spawn(async move {
            let (mut socket, _) = auth_listener.accept().await.unwrap();
            let request = read_request(&mut socket).await;
            let reply = http_response(
                "200 OK",
                "Set-Cookie: muzhi_session=sess123; HttpOnly; Path=/; Domain=.zmzai.cloud\r\n",
                r#"{"ok":true}"#,
            );
            socket.write_all(reply.as_bytes()).await.unwrap();
            let _ = socket.shutdown().await;
            let (mut profile, _) = auth_listener.accept().await.unwrap();
            let get = read_request(&mut profile).await;
            assert!(get.starts_with("GET /api/me "));
            assert!(get
                .to_ascii_lowercase()
                .contains("cookie: muzhi_session=sess123"));
            let response = http_response("200 OK", "", r#"{"user":{"name":"  青禾 "}}"#);
            profile.write_all(response.as_bytes()).await.unwrap();
            request
        });
        let memory_task = tokio::spawn(async move {
            let (mut socket, _) = memory_listener.accept().await.unwrap();
            let request = read_request(&mut socket).await;
            let reply = http_response(
                "200 OK",
                "",
                r#"{"token":"zmk_abc123","prefix":"zmk_abc","name":"tome-test01","id":"tok_1"}"#,
            );
            socket.write_all(reply.as_bytes()).await.unwrap();
            let _ = socket.shutdown().await;
            request
        });

        let auth_base = format!("http://127.0.0.1:{auth_port}");
        let memory_base = format!("http://127.0.0.1:{memory_port}");
        let result = tokio::time::timeout(
            Duration::from_secs(5),
            login_pkce(
                &auth_base,
                &memory_base,
                "tome-test01",
                |callback_url| {
                    let url = callback_url.to_string();
                    std::thread::spawn(move || {
                        let rest = url.strip_prefix("http://").unwrap();
                        let (host, path) = rest.split_once('/').unwrap();
                        let callback_port = path
                            .split_once('?')
                            .map(|(_, query)| query)
                            .unwrap_or("")
                            .split('&')
                            .find_map(|pair| pair.strip_prefix("port="))
                            .unwrap();
                        use std::io::Write;
                        let mut stream =
                            std::net::TcpStream::connect(format!("127.0.0.1:{callback_port}"))
                                .unwrap();
                        write!(
                            stream,
                            "GET /desktop/callback?code=test-code-123 HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n"
                        )
                        .unwrap();
                        let mut reply = String::new();
                        use std::io::Read;
                        let _ = stream.read_to_string(&mut reply);
                    });
                },
            ),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(result.token, "zmk_abc123");
        assert_eq!(result.session, "sess123");
        let public = serde_json::to_value(&result).unwrap();
        assert!(public.get("session").is_none());
        assert!(public.get("token").is_none());
        assert_eq!(result.prefix, "zmk_abc");
        assert_eq!(result.token_id, "tok_1");
        assert_eq!(result.display_name.as_deref(), Some("青禾"));
        assert_eq!(result.name, "tome-test01");

        let auth_request = auth_task.await.unwrap();
        assert!(auth_request.starts_with("POST /api/desktop "));
        assert!(auth_request.contains("\"action\":\"exchange\""));
        assert!(auth_request.contains("test-code-123") || auth_request.contains("\"code\":"));
        assert!(auth_request.contains("\"verifier\":"));
        let token_request = memory_task.await.unwrap();
        assert!(token_request.starts_with("POST /api/tokens "));
        assert!(token_request
            .to_ascii_lowercase()
            .contains("cookie: muzhi_session=sess123"));
        assert!(token_request.contains("\"name\":\"tome-test01\""));
    }
}
