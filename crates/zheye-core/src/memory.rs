use std::time::Duration;

use futures_util::StreamExt;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{Result, ZheyeError};

pub mod cloud;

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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OperationStatus {
    Processing,
    Completed,
    Failed,
    Cancelled,
    Expired,
}

fn malformed() -> ZheyeError {
    ZheyeError::Http {
        status: 502,
        message: "Memory 未返回有效的确认信息".into(),
    }
}

fn valid_segment(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && !matches!(value, "." | "..")
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

async fn sync_json(response: reqwest::Response) -> Result<Value> {
    if !response.status().is_success() {
        return Err(response_error(response).await);
    }
    response.json().await.map_err(|_| malformed())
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
            .redirect(reqwest::redirect::Policy::none())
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

    pub async fn account_id(&self) -> Result<String> {
        let data = sync_json(
            self.http
                .get(format!("{}/api/me", self.base))
                .timeout(Duration::from_secs(10))
                .bearer_auth(&self.token)
                .send()
                .await?,
        )
        .await?;
        data["userId"]
            .as_str()
            .filter(|id| !id.trim().is_empty())
            .map(str::to_owned)
            .ok_or_else(malformed)
    }

    /// A space folder can have come from a different account. Write access
    /// alone (e.g. an administrator) is not proof this is *our* desktop bank.
    pub async fn verify_owned_bank(&self, bank_id: &str) -> Result<()> {
        if !valid_segment(bank_id) || !bank_id.starts_with("lec_") {
            return Err(ZheyeError::InvalidName("无效的空间记忆库".into()));
        }
        let data = sync_json(
            self.http
                .get(format!("{}/api/banks", self.base))
                .timeout(Duration::from_secs(12))
                .bearer_auth(&self.token)
                .send()
                .await?,
        )
        .await?;
        let bank = data["banks"]
            .as_array()
            .and_then(|rows| rows.iter().find(|row| row["bankId"] == bank_id));
        match bank {
            Some(row) if row["owned"] == true => Ok(()),
            // Only query a listed, manageable bank. Old Memory versions do
            // not expose owned. POST is idempotent for the actual lec_ owner.
            Some(row) if row.get("owned").is_none() && row["canDelete"] == true => {
                self.register_bank(bank_id, bank_id, true).await
            }
            _ => Err(ZheyeError::Http {
                status: 403,
                message: "此空间不属于当前账号或授权已撤销".into(),
            }),
        }
    }

    pub async fn create_bank(&self, bank_id: &str, name: &str) -> Result<()> {
        self.register_bank(bank_id, name, false).await
    }

    async fn register_bank(&self, bank_id: &str, name: &str, existing_only: bool) -> Result<()> {
        let res = self
            .http
            .post(format!("{}/api/banks", self.base))
            .timeout(Duration::from_secs(20))
            .bearer_auth(&self.token)
            .json(&serde_json::json!({ "bankId": bank_id, "name": name }))
            .send()
            .await?;
        let data = sync_json(res).await?;
        if data["ok"] != true
            || data["bankId"] != bank_id
            || (existing_only && data["idempotent"] != true)
        {
            return Err(malformed());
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
        self.submit_page(bank_id, document_id, path, title, content, None)
            .await
    }

    pub async fn submit_page(
        &self,
        bank_id: &str,
        document_id: &str,
        path: &str,
        title: &str,
        content: &str,
        revision: Option<&str>,
    ) -> Result<UpsertPageResponse> {
        if !valid_segment(bank_id) || !valid_segment(document_id) {
            return Err(ZheyeError::InvalidName("无效的记忆库或文档".into()));
        }
        let mut body = serde_json::json!({
            "documentId": document_id,
            "path": path,
            "title": title,
            "content": content,
        });
        if let Some(id) = revision {
            body["revisionId"] = id.into();
        }
        let res = self
            .http
            .post(format!("{}/api/banks/{bank_id}/pages", self.base))
            .bearer_auth(&self.token)
            .timeout(Duration::from_secs(30))
            .json(&body)
            .send()
            .await?;
        let accepted = res.status().as_u16() == 202;
        let data = sync_json(res).await?;
        let operation = data
            .get("operationId")
            .or_else(|| data.get("operation_id"))
            .filter(|op| !op.is_null());
        let operation_id = operation.and_then(Value::as_str);
        if data["success"] == false
            || data.get("bank_id").is_some_and(|id| id != bank_id)
            || data.get("documentId").is_some_and(|id| id != document_id)
            || operation.is_some() && !operation_id.is_some_and(valid_segment)
            || operation_id.is_none()
                && (accepted || data["async"] == true || data["success"] != true)
        {
            return Err(malformed());
        }
        Ok(UpsertPageResponse {
            document_id: Some(document_id.to_owned()),
            operation_id: operation_id.map(str::to_owned),
        })
    }

    pub async fn operation_status(
        &self,
        bank_id: &str,
        operation_id: &str,
    ) -> Result<OperationStatus> {
        if !valid_segment(bank_id) || !valid_segment(operation_id) {
            return Err(malformed());
        }
        let response = self
            .http
            .get(format!(
                "{}/api/banks/{bank_id}/operations/{operation_id}",
                self.base
            ))
            .timeout(Duration::from_secs(10))
            .bearer_auth(&self.token)
            .send()
            .await?;
        if response.status().as_u16() == 404 && !is_html_response(&response) {
            return Ok(OperationStatus::Expired);
        }
        let data = sync_json(response).await?;
        if data
            .get("operation_id")
            .or_else(|| data.get("id"))
            .is_some_and(|id| id != operation_id)
        {
            return Err(malformed());
        }
        match data["status"].as_str() {
            Some("pending" | "processing" | "running" | "queued") => {
                Ok(OperationStatus::Processing)
            }
            Some("completed") => Ok(OperationStatus::Completed),
            Some("failed") => Ok(OperationStatus::Failed),
            Some("cancelled" | "canceled") => Ok(OperationStatus::Cancelled),
            Some("not_found") => Ok(OperationStatus::Expired),
            _ => Err(malformed()),
        }
    }

    pub async fn delete_document(&self, bank_id: &str, document_id: &str) -> Result<()> {
        if !valid_segment(bank_id) || !valid_segment(document_id) {
            return Err(ZheyeError::InvalidName("无效的记忆库或文档".into()));
        }
        let res = self
            .http
            .delete(format!(
                "{}/api/banks/{bank_id}/documents/{document_id}",
                self.base
            ))
            .timeout(Duration::from_secs(20))
            .bearer_auth(&self.token)
            .send()
            .await?;
        if res.status().as_u16() == 404 {
            let data: Value = res.json().await.map_err(|_| malformed())?;
            return if data["error"] == "NOT_FOUND" || data["upstream_status"] == 404 {
                Ok(())
            } else {
                Err(malformed())
            };
        }
        if res.status().as_u16() == 204 {
            return Ok(());
        }
        let data = sync_json(res).await?;
        if (data["success"] != true && data["ok"] != true)
            || data.get("document_id").is_some_and(|id| id != document_id)
        {
            return Err(malformed());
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
        self.ask_scoped(
            cloud::ScopedAsk {
                query,
                history,
                banks,
                library: false,
                strict: false,
                report: None,
            },
            on_event,
        )
        .await
    }

    /// Retained for older Rust clients. Never send selected text to Memory:
    /// writing and organizing now require an explicitly configured generator.
    #[allow(clippy::too_many_arguments)]
    pub async fn ai_action_stream<F>(
        &self,
        _action: &str,
        _selection: &str,
        _context: Option<&str>,
        _instruction: Option<&str>,
        _target_lang: Option<&str>,
        _on_event: F,
    ) -> Result<()>
    where
        F: FnMut(AskStreamEvent),
    {
        Err(ZheyeError::Http {
            status: 400,
            message: "请先选择本地或账号模型进行写作和整理".into(),
        })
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
        while let Some(end) = event_end(&buf) {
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

    pub(super) async fn read_http(socket: &mut tokio::net::TcpStream) -> String {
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

    pub(super) fn response(status: &str, content_type: &str, body: &str) -> String {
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
                .ask_stream("问题", &["bank_1".into()], &[], |event| {
                    events.push(event)
                })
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
    async fn verifies_account_and_poll_receipts_without_resending_the_page() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let mut requests = Vec::new();
            for (status, body) in [
                ("200 OK", r#"{"userId":"alice"}"#),
                ("200 OK", r#"{"banks":[{"bankId":"lec_a","owned":true}]}"#),
                (
                    "202 Accepted",
                    r#"{"operation_id":"op-a","operationId":"op-a","documentId":"tome-a"}"#,
                ),
                ("200 OK", r#"{"operation_id":"op-a","status":"pending"}"#),
                ("200 OK", r#"{"operation_id":"op-a","status":"processing"}"#),
                ("200 OK", r#"{"operation_id":"op-a","status":"completed"}"#),
                ("403 Forbidden", r#"{"error":"FORBIDDEN"}"#),
                (
                    "200 OK",
                    r#"{"banks":[{"bankId":"lec_a","owned":false,"canDelete":true}]}"#,
                ),
                ("200 OK", r#"{"banks":[]}"#),
            ] {
                let (mut socket, _) = listener.accept().await.unwrap();
                requests.push(read_http(&mut socket).await);
                socket
                    .write_all(response(status, "application/json", body).as_bytes())
                    .await
                    .unwrap();
            }
            requests
        });
        let client = MemoryClient::new(format!("http://{addr}"), "test").unwrap();
        assert_eq!(client.account_id().await.unwrap(), "alice");
        client.verify_owned_bank("lec_a").await.unwrap();
        let op = client
            .submit_page(
                "lec_a",
                "tome-a",
                "A.md",
                "title",
                "only this note",
                Some("v1"),
            )
            .await
            .unwrap();
        assert_eq!(op.operation_id.as_deref(), Some("op-a"));
        for expected in [
            OperationStatus::Processing,
            OperationStatus::Processing,
            OperationStatus::Completed,
        ] {
            assert_eq!(
                client.operation_status("lec_a", "op-a").await.unwrap(),
                expected
            );
        }
        assert!(matches!(
            client.operation_status("lec_a", "op-a").await,
            Err(ZheyeError::Http { status: 403, .. })
        ));
        assert!(client.verify_owned_bank("lec_a").await.is_err());
        assert!(client.verify_owned_bank("lec_a").await.is_err());
        let requests = server.await.unwrap();
        assert!(requests[0].starts_with("GET /api/me "));
        assert!(requests[2].contains("\"revisionId\":\"v1\""));
        assert_eq!(
            requests
                .iter()
                .filter(|r| r.contains("only this note"))
                .count(),
            1
        );
        assert!(requests[3..7]
            .iter()
            .all(|r| r.starts_with("GET /api/banks/lec_a/operations/op-a ")));
        assert!(requests.iter().all(|r| r
            .to_ascii_lowercase()
            .contains("authorization: bearer test")));
    }

    #[tokio::test]
    async fn malformed_acceptance_and_mismatched_operation_are_never_success() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            for (status, body) in [
                ("202 Accepted", r#"{"success":true}"#),
                ("202 Accepted", r#"{"operationId":"bad/../id"}"#),
                ("200 OK", r#"{"operation_id":"op-b","status":"completed"}"#),
                ("200 OK", r#"{"success":true}"#),
            ] {
                let (mut socket, _) = listener.accept().await.unwrap();
                read_http(&mut socket).await;
                socket
                    .write_all(response(status, "application/json", body).as_bytes())
                    .await
                    .unwrap();
            }
        });
        let client = MemoryClient::new(format!("http://{addr}"), "test").unwrap();
        for _ in 0..2 {
            assert!(client
                .upsert_page("lec_a", "tome-a", "A.md", "A", "test")
                .await
                .is_err());
        }
        assert!(client.operation_status("lec_a", "../").await.is_err());
        assert!(client.operation_status("lec_a", "op-a").await.is_err());
        let old = client
            .upsert_page("lec_a", "tome-a", "A.md", "A", "test")
            .await
            .unwrap();
        assert!(old.operation_id.is_none());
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
        assert!(client
            .ai_action_stream("rewrite", "原始文本", None, None, None, |_| {})
            .await
            .is_err());
        let requests = server.await.unwrap();
        assert!(requests[0].starts_with("POST /api/banks/bank_1/pages "));
        assert!(requests[0]
            .to_ascii_lowercase()
            .contains("authorization: bearer zmk_secret"));
        assert!(requests[0].contains("\"documentId\":\"tome-abc\""));
        assert!(requests[1].starts_with("DELETE /api/banks/bank_1/documents/tome-abc "));
        assert!(requests[2].starts_with("POST /api/ask/stream "));
        assert!(requests[2].contains("前情"));
        assert_eq!(requests.len(), 3);
    }
}
