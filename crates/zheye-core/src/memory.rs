use std::time::Duration;

use futures_util::StreamExt;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{Result, ZheyeError};

pub fn default_memory_base() -> String {
    std::env::var("TOME_MEMORY_URL")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "https://memory.zmzai.cloud".to_string())
}

pub fn default_auth_base() -> String {
    std::env::var("TOME_AUTH_URL")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "https://auth.zmzai.cloud".to_string())
}

impl From<reqwest::Error> for ZheyeError {
    fn from(err: reqwest::Error) -> Self {
        ZheyeError::Network(err.to_string())
    }
}

fn looks_like_html(text: &str) -> bool {
    let lower = text.trim_start().to_ascii_lowercase();
    lower.starts_with('<') || lower.contains("<html") || lower.contains("<!doctype")
}

/// Turn an upstream error body into a short, user-facing message. HTML error
/// pages from proxies/static hosts must never be rendered as AI output.
pub fn http_error_message(status: u16, text: &str) -> String {
    if let Some(message) = serde_json::from_str::<Value>(text).ok().and_then(|value| {
        value
            .get("message")
            .and_then(Value::as_str)
            .or_else(|| value.get("error").and_then(Value::as_str))
            .map(str::to_string)
    }) {
        if !looks_like_html(&message) {
            return message.chars().take(240).collect();
        }
        return format!("远程服务返回了 HTML 页面（HTTP {status}），请稍后重试");
    }
    let trimmed = text.trim();
    if looks_like_html(trimmed) {
        return format!("远程服务返回了 HTML 页面（HTTP {status}），请检查服务地址或稍后重试");
    }
    let compact = trimmed.split_whitespace().collect::<Vec<_>>().join(" ");
    if compact.is_empty() {
        format!("远程 AI 服务返回错误（HTTP {status}）")
    } else {
        compact.chars().take(200).collect()
    }
}

pub async fn response_error(res: reqwest::Response) -> ZheyeError {
    let status = res.status().as_u16();
    let text = res.text().await.unwrap_or_default();
    ZheyeError::Http {
        status,
        message: http_error_message(status, &text),
    }
}

fn is_html_response(res: &reqwest::Response) -> bool {
    res.headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.to_ascii_lowercase().contains("text/html"))
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AskHistoryTurn {
    pub role: String,
    pub content: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct AskStreamEvent {
    pub event: String,
    pub data: Value,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpsertPageResponse {
    #[serde(default)]
    pub document_id: Option<String>,
    #[serde(default)]
    pub operation_id: Option<String>,
}

#[derive(Clone)]
pub struct MemoryClient {
    base: String,
    token: String,
    http: Client,
}

impl MemoryClient {
    pub fn new(base: impl Into<String>, token: impl Into<String>) -> Result<Self> {
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .build()?;
        Ok(Self {
            base: base.into().trim_end_matches('/').to_string(),
            token: token.into(),
            http,
        })
    }

    pub fn base_url(&self) -> &str {
        &self.base
    }

    pub async fn create_bank(&self, bank_id: &str, name: &str) -> Result<()> {
        let res = self
            .http
            .post(format!("{}/api/banks", self.base))
            .bearer_auth(&self.token)
            .json(&serde_json::json!({ "bankId": bank_id, "name": name }))
            .send()
            .await?;
        if !res.status().is_success() {
            return Err(response_error(res).await);
        }
        Ok(())
    }

    pub async fn upsert_page(
        &self,
        bank_id: &str,
        document_id: &str,
        path: &str,
        title: &str,
        content: &str,
    ) -> Result<UpsertPageResponse> {
        let res = self
            .http
            .post(format!("{}/api/banks/{bank_id}/pages", self.base))
            .bearer_auth(&self.token)
            .json(&serde_json::json!({
                "documentId": document_id,
                "path": path,
                "title": title,
                "content": content,
            }))
            .send()
            .await?;
        if !res.status().is_success() {
            return Err(response_error(res).await);
        }
        Ok(res.json::<UpsertPageResponse>().await.unwrap_or_default())
    }

    pub async fn delete_document(&self, bank_id: &str, document_id: &str) -> Result<()> {
        let res = self
            .http
            .delete(format!(
                "{}/api/banks/{bank_id}/documents/{document_id}",
                self.base
            ))
            .bearer_auth(&self.token)
            .send()
            .await?;
        if res.status().as_u16() == 404 {
            return Ok(());
        }
        if !res.status().is_success() {
            return Err(response_error(res).await);
        }
        Ok(())
    }

    pub async fn ask_stream<F>(
        &self,
        query: &str,
        banks: &[String],
        history: &[AskHistoryTurn],
        on_event: F,
    ) -> Result<()>
    where
        F: FnMut(AskStreamEvent),
    {
        let res = self
            .http
            .post(format!("{}/api/ask/stream", self.base))
            .bearer_auth(&self.token)
            .json(&serde_json::json!({
                "query": query,
                "banks": banks,
                "history": history,
            }))
            .send()
            .await?;
        if !res.status().is_success() || is_html_response(&res) {
            return Err(response_error(res).await);
        }
        consume_sse(res, on_event).await
    }

    /// Start a writing action (continue/rewrite/translate/summarize/expand/custom)
    /// through `POST /api/ai/stream`. Events: `delta`, `done`, `error`.
    #[allow(clippy::too_many_arguments)]
    pub async fn ai_action_stream<F>(
        &self,
        action: &str,
        selection: &str,
        context: Option<&str>,
        instruction: Option<&str>,
        target_lang: Option<&str>,
        on_event: F,
    ) -> Result<()>
    where
        F: FnMut(AskStreamEvent),
    {
        let mut body = serde_json::json!({
            "action": action,
            "selection": selection,
        });
        if let Some(context) = context.filter(|value| !value.is_empty()) {
            body["context"] = serde_json::Value::String(context.to_string());
        }
        if let Some(instruction) = instruction.filter(|value| !value.is_empty()) {
            body["instruction"] = serde_json::Value::String(instruction.to_string());
        }
        if let Some(target_lang) = target_lang.filter(|value| !value.is_empty()) {
            body["targetLang"] = serde_json::Value::String(target_lang.to_string());
        }
        let res = self
            .http
            .post(format!("{}/api/ai/stream", self.base))
            .bearer_auth(&self.token)
            .json(&body)
            .send()
            .await?;
        if !res.status().is_success() || is_html_response(&res) {
            return Err(response_error(res).await);
        }
        consume_sse(res, on_event).await
    }
}

async fn consume_sse<F>(res: reqwest::Response, mut on_event: F) -> Result<()>
where
    F: FnMut(AskStreamEvent),
{
    let mut stream = res.bytes_stream();
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
        buf.extend_from_slice(&chunk);
        loop {
            let Some(end) = event_end(&buf) else {
                break;
            };
            let block: Vec<u8> = buf.drain(..end).collect();
            let text = String::from_utf8_lossy(&block);
            let mut event = "message".to_string();
            let mut data = String::new();
            for line in text.lines() {
                if let Some(rest) = line.strip_prefix("event:") {
                    event = rest.trim().to_string();
                } else if let Some(rest) = line.strip_prefix("data:") {
                    data.push_str(rest.trim());
                }
            }
            if data.is_empty() {
                continue;
            }
            if data.trim_start().starts_with('<') {
                return Err(ZheyeError::Http {
                    status: 502,
                    message: "远程 AI 服务返回了 HTML 而不是事件流，接口可能不存在或尚未部署"
                        .to_string(),
                });
            }
            let parsed: Value = serde_json::from_str(&data)?;
            if event == "error" && parsed["message"].as_str().is_some_and(looks_like_html) {
                return Err(ZheyeError::Http {
                    status: 502,
                    message: "远程 AI 服务暂不可用，请稍后重试".into(),
                });
            }
            let finished = matches!(event.as_str(), "done" | "error");
            on_event(AskStreamEvent {
                event,
                data: parsed,
            });
            if finished {
                return Ok(());
            }
        }
    }
    Err(ZheyeError::Http {
        status: 502,
        message: "远程 AI 连接提前中断，请重试".into(),
    })
}

fn event_end(buf: &[u8]) -> Option<usize> {
    buf.windows(2).enumerate().find_map(|(i, pair)| {
        if pair == b"\n\n" {
            Some(i + 2)
        } else if pair == b"\n\r" && buf.get(i + 2) == Some(&b'\n') {
            Some(i + 3)
        } else {
            None
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn finds_event_boundaries() {
        let buf = b"event: sources\ndata: {}\n\nevent: done\ndata: {}\n\n";
        assert_eq!(event_end(buf), Some(25));
        assert_eq!(event_end(b"abc\r\n\r\n"), Some(7));
        assert_eq!(event_end(b"no boundary"), None);
    }

    #[test]
    fn humanizes_html_error_pages_and_json_errors() {
        let html = "<!DOCTYPE html><html><head><title>404: This page could not be found.</title></head><body>...</body></html>";
        let message = http_error_message(404, html);
        let wrapped = serde_json::json!({"message": html}).to_string();
        assert!(!http_error_message(404, &wrapped).contains('<'));
        assert!(message.contains("HTML 页面"));
        assert!(message.contains("404"));
        assert!(!message.contains("<!DOCTYPE"));
        assert_eq!(
            http_error_message(401, r#"{"error":"UNAUTHORIZED"}"#),
            "UNAUTHORIZED"
        );
    }

    async fn read_http(socket: &mut tokio::net::TcpStream) -> String {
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

    fn response(status: &str, content_type: &str, body: &str) -> String {
        format!(
            "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    }

    #[tokio::test]
    async fn rejects_interrupted_or_html_streams_without_displaying_the_body() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            for raw in [
                response("404 Not Found", "text/html", "<html>missing</html>"),
                response(
                    "200 OK",
                    "text/event-stream",
                    "event: sources\r\ndata: {}\r\n\r\n",
                ),
                response(
                    "200 OK",
                    "text/event-stream",
                    "event: error\ndata: {\"message\":\"<html>missing</html>\"}\n\n",
                ),
            ] {
                let (mut socket, _) = listener.accept().await.unwrap();
                read_http(&mut socket).await;
                socket.write_all(raw.as_bytes()).await.unwrap();
            }
        });
        let client = MemoryClient::new(format!("http://{addr}"), "test").unwrap();
        for expected in ["404", "中断", "暂不可用"] {
            let mut events = Vec::new();
            let err = client
                .ask_stream("问题", &[], &[], |event| events.push(event))
                .await
                .unwrap_err()
                .to_string();
            assert!(err.contains(expected), "{err}");
            assert!(!err.contains('<'));
            assert_eq!(events.len(), usize::from(expected == "中断"));
        }
        server.await.unwrap();
    }

    #[tokio::test]
    async fn speaks_upsert_delete_and_sse_streams_over_http() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let responses = [
                response(
                    "202 Accepted",
                    "application/json",
                    r#"{"success":true,"operationId":"op-1"}"#,
                ),
                response("404 Not Found", "application/json", r#"{"error":"NOT_FOUND"}"#),
                response(
                    "200 OK",
                    "text/event-stream",
                    "event: sources\ndata: {\"sources\":[],\"totalHits\":0}\n\nevent: delta\ndata: {\"text\":\"你好\"}\n\nevent: done\ndata: {\"llmDisabled\":false,\"totalHits\":0}\n\n",
                ),
                response(
                    "200 OK",
                    "text/event-stream",
                    "event: delta\ndata: {\"text\":\"改写\"}\n\nevent: done\ndata: {\"llmDisabled\":false}\n\n",
                ),
            ];
            let mut requests = Vec::new();
            for raw in responses {
                let (mut socket, _) = listener.accept().await.unwrap();
                requests.push(read_http(&mut socket).await);
                socket.write_all(raw.as_bytes()).await.unwrap();
                let _ = socket.shutdown().await;
            }
            requests
        });
        let client = MemoryClient::new(format!("http://{addr}"), "zmk_secret").unwrap();
        let upsert = client
            .upsert_page("bank_1", "tome-abc", "Notes/A.md", "标题", "# 正文")
            .await
            .unwrap();
        assert_eq!(upsert.operation_id.as_deref(), Some("op-1"));
        client.delete_document("bank_1", "tome-abc").await.unwrap();
        let mut events = Vec::new();
        client
            .ask_stream(
                "问题",
                &["bank_1".to_string()],
                &[AskHistoryTurn {
                    role: "user".into(),
                    content: "前情".into(),
                }],
                |event| events.push((event.event, event.data)),
            )
            .await
            .unwrap();
        assert_eq!(events.len(), 3);
        assert_eq!(events[0].0, "sources");
        assert_eq!(events[1].1["text"], "你好");
        let mut ai_events = Vec::new();
        client
            .ai_action_stream(
                "rewrite",
                "原始文本",
                Some("上下文"),
                Some("更正式"),
                Some("English"),
                |event| ai_events.push((event.event, event.data)),
            )
            .await
            .unwrap();
        assert_eq!(ai_events.len(), 2);
        assert_eq!(ai_events[0].0, "delta");
        assert_eq!(ai_events[0].1["text"], "改写");
        assert_eq!(ai_events[1].0, "done");
        let requests = server.await.unwrap();
        assert!(requests[0].starts_with("POST /api/banks/bank_1/pages "));
        assert!(requests[0]
            .to_ascii_lowercase()
            .contains("authorization: bearer zmk_secret"));
        assert!(requests[0].contains("\"documentId\":\"tome-abc\""));
        assert!(requests[1].starts_with("DELETE /api/banks/bank_1/documents/tome-abc "));
        assert!(requests[2].starts_with("POST /api/ask/stream "));
        assert!(requests[2].contains("前情"));
        assert!(requests[3].starts_with("POST /api/ai/stream "));
        assert!(requests[3].contains("\"action\":\"rewrite\""));
        assert!(requests[3].contains("原始文本"));
        assert!(requests[3].contains("\"targetLang\":\"English\""));
    }
}
