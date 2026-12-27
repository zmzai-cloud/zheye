//! PAT-authenticated Memory API. Never accept an upstream knowledge-bank
//! identifier or an arbitrary URL from the renderer or a search result.
use std::collections::HashSet;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{consume_sse, is_html_response, malformed, response_error, valid_segment};
use super::{AskHistoryTurn, AskStreamEvent, MemoryClient};
use crate::error::{Result, ZheyeError};

const MAX_BANKS: usize = 10;

#[cfg(test)]
mod tests;

fn invalid(message: &str) -> ZheyeError {
    ZheyeError::Http {
        status: 400,
        message: message.to_string(),
    }
}

pub fn validate_banks(banks: &[String]) -> Result<()> {
    if banks.is_empty()
        || banks.len() > MAX_BANKS
        || !banks.iter().all(|id| valid_segment(id))
        || banks.iter().collect::<HashSet<_>>().len() != banks.len()
    {
        return Err(invalid("请明确选择 1 至 10 个不同的库"));
    }
    Ok(())
}

#[derive(Debug, Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Bank {
    pub bank_id: String,
    pub name: String,
    pub memory_count: u64,
    pub shared: Option<bool>,
    pub owned: Option<bool>,
    pub can_manage: bool,
}

#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(default)]
pub struct AskFeatures {
    pub strict: bool,
    pub library: bool,
    pub report: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TomePreview {
    pub filename: String,
    pub text: String,
    pub revision: String,
    pub shared: Option<bool>,
    pub audience_revision: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyReceipt {
    pub document_ids: Vec<String>,
    pub operation_ids: Vec<String>,
    #[serde(default)]
    pub unchanged_document_ids: Vec<String>,
}

pub struct ScopedAsk<'a> {
    pub query: &'a str,
    pub history: &'a [AskHistoryTurn],
    pub banks: &'a [String],
    pub library: bool,
    pub strict: bool,
    pub report: Option<&'a str>,
}

impl ScopedAsk<'_> {
    fn body(&self) -> Result<Value> {
        validate_banks(self.banks)?;
        if self.query.trim().is_empty() || self.query.encode_utf16().count() > 2000 {
            return Err(invalid("问题需为 1 到 2000 个字符"));
        }
        if !self.strict && (self.library || self.report.is_some()) {
            return Err(invalid("当前 Memory 版本不支持所选范围或报告"));
        }
        let mut body = json!({"query": self.query, "history": self.history, "banks": self.banks});
        if self.strict {
            body["strict"] = json!(true);
            if self.library {
                body["libraryBanks"] = json!(self.banks);
                body["banks"] = json!([]);
            }
        }
        if let Some(text) = self.report {
            if text.trim().is_empty() || text.encode_utf16().count() > 2000 {
                return Err(invalid("报告要求需为 1 到 2000 个字符"));
            }
            body["report"] = json!(text);
        }
        Ok(body)
    }
}

impl MemoryClient {
    async fn json_request(&self, request: reqwest::RequestBuilder) -> Result<Value> {
        let res = request
            .bearer_auth(&self.token)
            .timeout(Duration::from_secs(35))
            .send()
            .await?;
        if !res.status().is_success() || is_html_response(&res) {
            return Err(response_error(res).await);
        }
        res.json().await.map_err(|_| malformed())
    }

    fn bank_url(&self, bank: &str) -> Result<String> {
        if !valid_segment(bank) {
            return Err(invalid("无效的库标识"));
        }
        Ok(format!("{}/api/banks/{bank}", self.base))
    }

    pub async fn ask_features(&self) -> Result<AskFeatures> {
        let request = self.http.get(format!("{}/api/capabilities", self.base));
        let data = match self.json_request(request).await {
            Ok(data) => data,
            Err(ZheyeError::Http { status: 404, .. }) => return Ok(AskFeatures::default()),
            Err(error) => return Err(error),
        };
        Ok(serde_json::from_value(data["ask"].clone()).unwrap_or_default())
    }

    pub async fn visible_banks(&self) -> Result<Vec<Bank>> {
        let data = self
            .json_request(self.http.get(format!("{}/api/banks", self.base)))
            .await?;
        data["banks"]
            .as_array()
            .ok_or_else(malformed)?
            .iter()
            .map(|row| {
                let bank_id = row["bankId"]
                    .as_str()
                    .filter(|s| valid_segment(s))
                    .ok_or_else(malformed)?;
                Ok(Bank {
                    bank_id: bank_id.into(),
                    name: row["name"].as_str().unwrap_or(bank_id).into(),
                    memory_count: row["memoryCount"].as_u64().unwrap_or(0),
                    shared: row["shared"].as_bool(),
                    owned: row["owned"].as_bool(),
                    can_manage: row["canManage"]
                        .as_bool()
                        .unwrap_or(row["canDelete"] == true),
                })
            })
            .collect()
    }

    pub async fn search_bank(&self, bank: &str, library: bool, query: &str) -> Result<Vec<Value>> {
        let base = self.bank_url(bank)?;
        let (route, body) = if library {
            ("library/search", json!({"query":query, "maxTokens":4096}))
        } else {
            (
                "recall",
                json!({"query":query,"maxTokens":4096,"dedup":true,"source":"tool"}),
            )
        };
        let mut data = self
            .json_request(self.http.post(format!("{base}/{route}")).json(&body))
            .await?;
        let Value::Array(rows) = data["results"].take() else {
            return Err(malformed());
        };
        Ok(rows)
    }

    pub async fn library(&self, bank: &str, offset: u32) -> Result<Value> {
        let base = self.bank_url(bank)?;
        let request = self
            .http
            .get(format!("{base}/library"))
            .query(&[("offset", offset), ("limit", 30)]);
        self.json_request(request).await
    }

    pub async fn original(&self, bank: &str, document: &str, library: bool) -> Result<Value> {
        let base = self.bank_url(bank)?;
        if !valid_segment(document)
            && (library
                || document.len() > 256
                || !document.contains(':')
                || !document
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-:".contains(&b)))
        {
            return Err(invalid("无效的来源标识"));
        }
        let path = if library {
            "library/documents"
        } else {
            "documents"
        };
        let doc = self
            .json_request(self.http.get(format!("{base}/{path}/{document}")))
            .await?;
        if (library && doc["documentId"] != document)
            || (!library && (doc["bank_id"] != bank || doc["id"] != document))
        {
            return Err(malformed());
        }
        Ok(doc)
    }

    pub async fn preview_tome(&self, target: &str, source: &str, id: &str) -> Result<TomePreview> {
        let base = self.bank_url(target)?;
        let query = [("sourceBankId", source), ("documentId", id)];
        let value = self
            .json_request(self.http.get(format!("{base}/library/tome")).query(&query))
            .await?;
        let page: TomePreview = serde_json::from_value(value).map_err(|_| malformed())?;
        if page.revision.len() != 64
            || page.text.trim().is_empty()
            || page.filename.trim().is_empty()
        {
            return Err(malformed());
        }
        Ok(page)
    }

    /// Only references an already-synced server revision. Local Markdown
    /// never enters the copy request, even if the user edits during preview.
    pub async fn confirm_tome(
        &self,
        target: &str,
        source: &str,
        id: &str,
        revision: &str,
        audience: Option<&str>,
    ) -> Result<CopyReceipt> {
        let base = self.bank_url(target)?;
        let mut body =
            json!({"sourceBankId":source,"documentId":id,"revision":revision,"confirmed":true});
        if let Some(audience) = audience {
            body["audienceRevision"] = json!(audience);
        }
        let data = self
            .json_request(self.http.post(format!("{base}/library/tome")).json(&body))
            .await?;
        let receipt: CopyReceipt = serde_json::from_value(data).map_err(|_| malformed())?;
        if receipt.document_ids.len() != 1
            || receipt.document_ids[0].trim().is_empty()
            || receipt
                .unchanged_document_ids
                .iter()
                .any(|id| id != &receipt.document_ids[0])
        {
            return Err(malformed());
        }
        Ok(receipt)
    }

    pub async fn ask_scoped<F>(&self, ask: ScopedAsk<'_>, on_event: F) -> Result<()>
    where
        F: FnMut(AskStreamEvent),
    {
        let response = self
            .http
            .post(format!("{}/api/ask/stream", self.base))
            .timeout(Duration::from_secs(180))
            .bearer_auth(&self.token)
            .json(&ask.body()?)
            .send()
            .await?;
        if !response.status().is_success() || is_html_response(&response) {
            return Err(response_error(response).await);
        }
        consume_sse(response, on_event).await
    }
}
