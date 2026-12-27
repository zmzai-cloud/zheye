//! Direct OpenAI-compatible chat for account, user-configured and local servers.
//! Never surface raw HTTP errors or upstream error bodies: either can contain
//! credentials, internal addresses or excerpts of the user's notes.

use reqwest::{header, redirect, Client, Method, RequestBuilder, Response, Url};
use serde_json::{json, Value};
use std::{collections::HashSet, net::IpAddr, time::Duration};

pub struct Endpoint {
    pub base_url: String,
    pub api_key: Option<String>,
    pub session: Option<String>,
    pub model: String,
}

const INVALID_RESPONSE: &str = "模型服务返回的格式不兼容，请检查接口地址和模型名称";
const MAX_BODY: usize = 16 * 1024 * 1024;

fn network_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "模型服务响应超时，请稍后重试"
    } else if error.is_builder() {
        "模型服务地址或凭据格式不正确"
    } else if error.is_body() || error.is_decode() {
        "模型服务连接中断，请重试"
    } else {
        "无法连接模型服务，请确认地址正确且服务已启动"
    }
    .into()
}

fn ip_address(url: &Url) -> Option<IpAddr> {
    let ip = url
        .host_str()?
        .trim_matches(['[', ']'])
        .parse::<IpAddr>()
        .ok()?;
    Some(ip.to_canonical())
}

fn is_loopback(url: &Url) -> bool {
    let host = url.host_str().unwrap_or_default();
    host.trim_end_matches('.').eq_ignore_ascii_case("localhost")
        || ip_address(url).is_some_and(|ip| ip.is_loopback())
}

pub fn is_local(url: &Url) -> bool {
    is_loopback(url)
        || match ip_address(url) {
            Some(IpAddr::V4(ip)) => ip.is_private(),
            Some(IpAddr::V6(ip)) => ip.segments()[0] & 0xfe00 == 0xfc00, // fc00::/7
            None => false,
        }
}

impl Endpoint {
    fn request(&self, method: Method, path: &str) -> Result<RequestBuilder, String> {
        let invalid = "请填写有效的模型服务地址";
        let base = Url::parse(&self.base_url).map_err(|_| invalid)?;
        if !matches!(base.scheme(), "http" | "https")
            || !base.username().is_empty()
            || base.password().is_some()
            || base.query().is_some()
            || base.fragment().is_some()
        {
            return Err(invalid.into());
        }
        let mut client = Client::builder()
            .redirect(redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(Duration::from_secs(180))
            .timeout(Duration::from_secs(600));
        if is_local(&base) {
            client = client.no_proxy();
        }
        if self.session.is_some() && base.scheme() != "https" && !is_loopback(&base) {
            return Err("账号模型服务需要 HTTPS".into());
        }
        let url = format!("{}/{path}", self.base_url.trim_end_matches('/'));
        let request = client.build().map_err(network_error)?.request(method, url);
        if let Some(session) = &self.session {
            let mut cookie = header::HeaderValue::from_str(&format!("muzhi_session={session}"))
                .map_err(|_| "请重新登录 ZMZAI 账号")?;
            cookie.set_sensitive(true);
            Ok(request.header(header::COOKIE, cookie))
        } else if let Some(key) = self.api_key.as_deref().filter(|key| !key.is_empty()) {
            Ok(request.bearer_auth(key))
        } else {
            Ok(request)
        }
    }

    async fn send(&self, request: RequestBuilder) -> Result<Response, String> {
        let response = request.send().await.map_err(network_error)?;
        let status = response.status();
        if status.is_success() {
            return Ok(response);
        }
        let message = match status.as_u16() {
            300..=399 => "模型服务发生重定向，请填写最终接口地址",
            400 | 422 => "模型拒绝了请求，请检查模型名称、上下文长度和接口兼容性",
            401 if self.session.is_some() => "账号登录已失效，请重新登录 ZMZAI",
            401 => "模型服务认证失败，请检查 API Key",
            402 => "模型服务额度不足，请检查账户余额",
            403 => "当前凭据无权访问此模型服务",
            404 => "找不到模型或接口，请检查模型名称和服务地址",
            429 => "请求过于频繁或额度已用完，请稍后重试",
            _ => "模型服务暂时不可用，请稍后重试",
        };
        Err(format!("{message}（HTTP {}）", status.as_u16()))
    }
}

fn append(buf: &mut Vec<u8>, chunk: &[u8]) -> Result<(), String> {
    if buf.len() + chunk.len() > MAX_BODY {
        return Err("模型服务返回的数据过大".into());
    }
    buf.extend_from_slice(chunk);
    Ok(())
}

fn value(bytes: &[u8]) -> Result<Value, String> {
    let data: Value = serde_json::from_slice(bytes).map_err(|_| INVALID_RESPONSE)?;
    if !data["error"].is_null() {
        return Err("模型服务返回错误，请检查模型配置或稍后重试".into());
    }
    Ok(data)
}

pub async fn list_models(endpoint: &Endpoint) -> Result<Vec<String>, String> {
    let request = endpoint
        .request(Method::GET, "models")?
        .timeout(Duration::from_secs(20));
    let mut response = endpoint.send(request).await?;
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network_error)? {
        append(&mut body, &chunk)?;
    }
    let data = value(&body)?;
    // OpenAI exposes data[].id, while the ZMZAI relay also reports channel health.
    let openai = data["data"].as_array();
    let models = openai
        .or_else(|| data["models"].as_array())
        .ok_or(INVALID_RESPONSE)?;
    let mut seen = HashSet::new();
    let ids = models
        .iter()
        .filter_map(|item| {
            if openai.is_some() {
                item["id"].as_str()
            } else if item["availableChannels"].as_u64()? > 0 {
                item["model"].as_str()
            } else {
                None
            }
        })
        .map(str::trim)
        .filter(|id| !id.is_empty() && !id.chars().any(char::is_control) && seen.insert(*id))
        .map(str::to_owned)
        .collect();
    Ok(ids)
}

#[derive(Default)]
struct Chat {
    text: String,
    finished: bool,
}

impl Chat {
    fn accept(&mut self, payload: &[u8], emit: &mut impl FnMut(&str)) -> Result<(), String> {
        let frame = value(payload)?;
        let choice = &frame["choices"][0];
        match choice["finish_reason"].as_str() {
            Some("length") => return Err("模型输出达到长度上限，请缩小内容范围后重试".into()),
            Some("content_filter") => return Err("模型未能生成此内容".into()),
            Some(_) => self.finished = true,
            None => {}
        }
        // A server may answer with a single non-streamed completion even when
        // streaming was requested. Never forward reasoning or tool call fields.
        let content = choice["delta"]["content"]
            .as_str()
            .or_else(|| choice["message"]["content"].as_str());
        if let Some(text) = content.filter(|text| !text.is_empty()) {
            if self.text.len() + text.len() > MAX_BODY {
                return Err("模型输出过长，请缩小内容范围后重试".into());
            }
            self.text.push_str(text);
            emit(text);
        }
        Ok(())
    }

    fn finish(self) -> Result<String, String> {
        if self.text.trim().is_empty() {
            Err("模型没有返回文本，请检查对话模型是否可用".into())
        } else {
            Ok(self.text)
        }
    }

    fn sse_line(&mut self, line: &[u8], emit: &mut impl FnMut(&str)) -> Result<bool, String> {
        let line = std::str::from_utf8(line)
            .map_err(|_| INVALID_RESPONSE)?
            .trim();
        if line
            .strip_prefix("event:")
            .is_some_and(|event| event.trim() == "error")
        {
            return Err("模型服务返回错误，请稍后重试".into());
        }
        match line.strip_prefix("data:").map(str::trim) {
            Some("[DONE]") => return Ok(true),
            Some("") | None => {}
            Some(payload) => self.accept(payload.as_bytes(), emit)?,
        }
        Ok(false)
    }
}

pub async fn generate<F>(endpoint: &Endpoint, prompt: &str, mut emit: F) -> Result<String, String>
where
    F: FnMut(&str) + Send,
{
    let request = endpoint
        .request(Method::POST, "chat/completions")?
        .json(&json!({
            "model": endpoint.model,
            "messages": [{ "role": "user", "content": prompt }],
            "stream": true,
        }));
    let mut response = endpoint.send(request).await?;
    let mut chat = Chat::default();
    let mut pending = Vec::new();
    // Split at byte-level line endings, never at HTTP chunk boundaries. A
    // multi-byte character can span several chunks. Sniff JSON for servers that
    // ignore stream=true and/or set an inaccurate Content-Type.
    while let Some(chunk) = response.chunk().await.map_err(network_error)? {
        append(&mut pending, &chunk)?;
        let first = pending.iter().find(|b| !b.is_ascii_whitespace());
        if first == Some(&b'{') {
            while let Some(rest) = response.chunk().await.map_err(network_error)? {
                append(&mut pending, &rest)?;
            }
            chat.accept(&pending, &mut emit)?;
            return chat.finish();
        }
        if first == Some(&b'<') {
            return Err(INVALID_RESPONSE.into());
        }
        let mut consumed = 0;
        for line in pending.split_inclusive(|b| *b == b'\n') {
            if !line.ends_with(b"\n") {
                break;
            }
            consumed += line.len();
            if chat.sse_line(line, &mut emit)? {
                return chat.finish();
            }
        }
        pending.drain(..consumed);
    }
    if chat.sse_line(&pending, &mut emit)? || chat.finished {
        chat.finish()
    } else {
        Err("模型服务连接提前中断，请重试".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
    use tokio::net::TcpListener;
    use tokio::task::JoinHandle;

    #[test]
    fn recognizes_local_addresses_without_dns() {
        for host in [
            "localhost",
            "127.0.0.2",
            "[::1]",
            "[::ffff:127.0.0.1]",
            "192.168.0.2",
            "10.0.0.9",
            "172.31.9.2",
            "[fd00::5]",
        ] {
            assert!(
                is_local(&Url::parse(&format!("http://{host}/")).unwrap()),
                "{host}"
            );
        }
        for host in [
            "localhost.example.org",
            "172.32.0.2",
            "8.8.8.8",
            "[2001:db8::1]",
        ] {
            assert!(
                !is_local(&Url::parse(&format!("http://{host}/")).unwrap()),
                "{host}"
            );
        }
    }

    async fn mock(status: &str, body: &str) -> (Endpoint, JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = Endpoint {
            base_url: format!("http://{}/v1", listener.local_addr().unwrap()),
            model: "qwen:8b".into(),
            session: None,
            api_key: None,
        };
        // Deliberately split UTF-8 codepoints, frame boundaries and [DONE].
        let mut reply =
            format!("HTTP/1.1 {status}\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n")
                .into_bytes();
        for part in body.as_bytes().chunks(2) {
            reply.extend_from_slice(format!("{:x}\r\n", part.len()).as_bytes());
            reply.extend_from_slice(part);
            reply.extend_from_slice(b"\r\n");
        }
        reply.extend_from_slice(b"0\r\n\r\n");
        let server = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let mut stream = BufReader::new(socket);
            let mut request = String::new();
            while !request.ends_with("\r\n\r\n") {
                assert_ne!(stream.read_line(&mut request).await.unwrap(), 0);
            }
            let length = request
                .to_ascii_lowercase()
                .lines()
                .find_map(|line| {
                    line.strip_prefix("content-length:")?
                        .trim()
                        .parse::<usize>()
                        .ok()
                })
                .unwrap_or(0);
            let mut data = vec![0; length];
            stream.read_exact(&mut data).await.unwrap();
            request.push_str(std::str::from_utf8(&data).unwrap());
            stream.get_mut().write_all(&reply).await.unwrap();
            request
        });
        (endpoint, server)
    }

    #[tokio::test]
    async fn discovers_models_with_the_correct_authentication() {
        let (mut endpoint, server) = mock(
            "200 OK",
            r#"{"data":[{"id":"qwen:8b"},{"id":"a/b"},{"id":"qwen:8b"},{"id":"  "}]}"#,
        )
        .await;
        endpoint.api_key = Some("user-key".into());
        assert_eq!(list_models(&endpoint).await.unwrap(), ["qwen:8b", "a/b"]);
        let request = server.await.unwrap();
        assert!(request.starts_with("GET /v1/models "));
        assert!(request.contains("authorization: Bearer user-key\r\n"));
        assert!(!request.contains("cookie:"));

        let (mut endpoint, server) = mock(
            "200 OK",
            r#"{"models":[
                {"model":"a","availableChannels":0},
                {"model":"b","availableChannels":1},
                {"model":"c"}
            ]}"#,
        )
        .await;
        endpoint.api_key = Some("unused".into());
        endpoint.session = Some("session-value".into());
        assert_eq!(list_models(&endpoint).await.unwrap(), ["b"]);
        let request = server.await.unwrap();
        assert!(request.contains("cookie: muzhi_session=session-value\r\n"));
        assert!(!request.contains("authorization:"));
    }

    #[tokio::test]
    async fn streams_local_chat_without_credentials() {
        let (endpoint, server) = mock(
            "200 OK",
            concat!(
                ": ping\r\n\r\n",
                "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"hidden\"}}]}\r\n\r\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"一\"}}]}\r\n\r\n",
                "data:{\"choices\":[{\"delta\":{\"content\":\" 🍃\"}}]}\n\n",
                "data: {\"choices\":[],\"usage\":{}}\n\n",
                "data: [DONE]\n\n"
            ),
        )
        .await;
        let mut chunks = Vec::new();
        let text = generate(&endpoint, "摘要", |s| chunks.push(s.to_owned()))
            .await
            .unwrap();
        assert_eq!(chunks, ["一", " 🍃"]);
        assert_eq!(text, "一 🍃");
        let request = server.await.unwrap();
        assert!(request.starts_with("POST /v1/chat/completions "));
        assert!(!request.contains("authorization:"));
        assert!(!request.contains("cookie:"));
        let data: Value = serde_json::from_str(request.split_once("\r\n\r\n").unwrap().1).unwrap();
        assert_eq!(data["messages"], json!([{"role":"user","content":"摘要"}]));
        assert_eq!(data["stream"], true);
        assert_eq!(data["model"], "qwen:8b");
    }

    #[tokio::test]
    async fn accepts_plain_json_and_stop_without_a_done_marker() {
        for body in [
            "{\n\"choices\":[{\"message\":{\"content\":\"你好\"}}]}",
            "data: {\"choices\":[{\"delta\":{\"content\":\"你好\"},\"finish_reason\":\"stop\"}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"你好\"}}]}\ndata:[DONE]",
        ] {
            let (endpoint, server) = mock("200 OK", body).await;
            let mut text = String::new();
            assert_eq!(generate(&endpoint, "hi", |s| text.push_str(s)).await.unwrap(), "你好");
            assert_eq!(text, "你好");
            server.await.unwrap();
        }
    }

    #[tokio::test]
    async fn rejects_failed_or_incomplete_generations_without_exposing_secrets() {
        for (status, body, expected) in [
            ("307 Redirect\r\nLocation: /other", "secret", "重定向"),
            ("401 Unauthorized", "secret", "401"),
            ("200 OK", "<html>secret</html>", "不兼容"),
            (
                "200 OK",
                "data: {\"error\":{\"message\":\"secret\"}}\n\n",
                "错误",
            ),
            (
                "200 OK",
                "data: {\"choices\":[{\"delta\":{\"content\":\"部分\"}}]}\n\n",
                "中断",
            ),
            ("200 OK", "data: [DONE]\n\n", "没有返回文本"),
        ] {
            let (mut endpoint, server) = mock(status, body).await;
            endpoint.api_key = Some("secret".into());
            let err = generate(&endpoint, "secret", |_| {}).await.unwrap_err();
            assert!(err.contains(expected), "{err}");
            assert!(!err.contains("secret"));
            server.await.unwrap();
        }
    }
}
