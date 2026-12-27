use super::super::tests::{read_http, response};
use super::*;
use tokio::io::AsyncWriteExt;
use tokio::net::TcpListener;

async fn fixture(responses: Vec<String>) -> (MemoryClient, tokio::task::JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        let mut requests = Vec::new();
        for response in responses {
            let (mut io, _) = tokio::time::timeout(Duration::from_secs(8), listener.accept())
                .await
                .unwrap()
                .unwrap();
            let raw = read_http(&mut io).await;
            assert!(raw
                .to_lowercase()
                .contains("authorization: bearer test-account"));
            requests.push(raw);
            io.write_all(response.as_bytes()).await.unwrap();
        }
        requests
    });
    (MemoryClient::new(base, "test-account").unwrap(), server)
}

fn ok(data: Value) -> String {
    response("200 OK", "application/json", &data.to_string())
}

fn body(raw: &str) -> Value {
    serde_json::from_str(raw.split_once("\r\n\r\n").unwrap().1).unwrap()
}

#[test]
fn no_implicit_all_banks_or_library_fallback() {
    for ids in [
        vec![],
        vec!["".into()],
        vec!["..".into()],
        vec!["a/b".into()],
        vec!["a".into(), "a".into()],
        (0..11).map(|i| i.to_string()).collect(),
    ] {
        assert!(validate_banks(&ids).is_err());
    }
    let mut ask = ScopedAsk {
        banks: &["a".into()],
        library: true,
        query: "范围",
        history: &[],
        report: None,
        strict: false,
    };
    assert!(ask.body().is_err());
    ask.library = false;
    ask.report = Some("报告");
    assert!(ask.body().is_err());
    ask.report = None;
    assert_eq!(
        ask.body().unwrap(),
        json!({"banks":["a"],"query":"范围","history":[]})
    );
}

#[tokio::test]
async fn legacy_capabilities_and_permissions_preserve_unknown_audience() {
    let (client,server)=fixture(vec![
        ok(json!({"protocolVersion":1,"auth":{"pat":true}})),
        ok(json!({"banks":[{"bankId":"lec_old","name":"旧版","memoryCount":null,"canDelete":true}]})),
        response("403 Forbidden","application/json",r#"{"error":"FORBIDDEN"}"#),
    ]).await;
    let features = client.ask_features().await.unwrap();
    assert!(!features.strict && !features.library && !features.report);
    let banks = client.visible_banks().await.unwrap();
    assert_eq!(banks[0].owned, None);
    assert_eq!(banks[0].shared, None);
    assert!(banks[0].can_manage);
    let e = client
        .search_bank("lec_old", false, "决策")
        .await
        .unwrap_err();
    assert!(matches!(e, ZheyeError::Http { status: 403, .. }));
    let requests = server.await.unwrap();
    assert!(requests[2].starts_with("POST /api/banks/lec_old/recall "));
}

#[tokio::test]
async fn library_search_detail_and_report_send_only_explicit_scope() {
    let (client,server)=fixture(vec![
        ok(json!({"ask":{"strict":true,"library":true,"report":true}})),
        ok(json!({"documents":[],"total":0})),
        ok(json!({"results":[{"documentId":"doc-1","filename":"会议.pdf","page":4,"text":"立项"}]})),
        ok(json!({"documentId":"doc-1","passages":[{"page":4}]})),
        response("200 OK","text/event-stream","event: sources\ndata: {\"sources\":[]}\n\nevent: done\ndata: {}\n\n"),
    ]).await;
    let features = client.ask_features().await.unwrap();
    assert!(features.strict && features.library && features.report);
    assert_eq!(client.library("album", 30).await.unwrap()["total"], 0);
    let hits = client.search_bank("album", true, "进展").await.unwrap();
    assert_eq!(hits[0]["page"], 4);
    assert_eq!(
        client.original("album", "doc-1", true).await.unwrap()["passages"][0]["page"],
        4
    );
    let mut events = Vec::new();
    let history = [AskHistoryTurn {
        role: "user".into(),
        content: "为什么？".into(),
    }];
    client
        .ask_scoped(
            ScopedAsk {
                banks: &["album".into()],
                query: "项目",
                history: &history,
                strict: true,
                library: true,
                report: Some("生成周报"),
            },
            |event| events.push(event.event),
        )
        .await
        .unwrap();
    assert_eq!(events, ["sources", "done"]);
    let requests = server.await.unwrap();
    assert!(requests[1].starts_with("GET /api/banks/album/library?offset=30&limit=30 "));
    assert!(requests[2].starts_with("POST /api/banks/album/library/search "));
    assert!(requests[3].starts_with("GET /api/banks/album/library/documents/doc-1 "));
    assert!(requests[4].starts_with("POST /api/ask/stream "));
    assert_eq!(
        body(&requests[4]),
        json!({"banks":[],"libraryBanks":["album"],"strict":true,"query":"项目","history":history,"report":"生成周报"})
    );
}

#[tokio::test]
async fn tome_confirmation_forwards_only_approved_revisions_and_surfaces_conflicts() {
    let revision = "a".repeat(64);
    let audience = "b".repeat(64);
    let id = format!("tome-{}", "0".repeat(32));
    let (client,server)=fixture(vec![
        ok(json!({"text":"私人原文","filename":"个人.md","revision":revision,"shared":true,"audienceRevision":audience})),
        response("409 Conflict","application/json",r#"{"error":"PAGE_CHANGED"}"#),
    ]).await;
    let preview = client
        .preview_tome("target", "lec_source", &id)
        .await
        .unwrap();
    assert_eq!(preview.shared, Some(true));
    let err = client
        .confirm_tome(
            "target",
            "lec_source",
            &id,
            &preview.revision,
            preview.audience_revision.as_deref(),
        )
        .await
        .unwrap_err();
    assert!(matches!(err, ZheyeError::Http { status: 409, .. }));
    let requests = server.await.unwrap();
    assert!(requests[0].starts_with(
        "GET /api/banks/target/library/tome?sourceBankId=lec_source&documentId=tome-"
    ));
    assert!(requests[1].starts_with("POST /api/banks/target/library/tome "));
    assert_eq!(
        body(&requests[1]),
        json!({"sourceBankId":"lec_source","documentId":id,"confirmed":true,"revision":revision,"audienceRevision":audience})
    );
    assert!(!requests[1].contains("私人原文"));
}

#[tokio::test]
async fn stale_or_mismatched_sources_are_never_substituted() {
    let (client, server) = fixture(vec![
        response(
            "404 Not Found",
            "application/json",
            r#"{"error":"NOT_FOUND"}"#,
        ),
        ok(json!({"bank_id":"other","id":"same","original_text":"其他库"})),
        ok(json!({"documentId":"other","passages":[]})),
    ])
    .await;
    assert!(client.original("only", "../path", true).await.is_err());
    assert!(matches!(
        client.original("only", "lost", false).await.unwrap_err(),
        ZheyeError::Http { status: 404, .. }
    ));
    assert!(client.original("only", "same", false).await.is_err());
    assert!(client.original("only", "same", true).await.is_err());
    assert_eq!(server.await.unwrap().len(), 3);
}

#[tokio::test]
async fn old_library_omits_audience_and_unexpected_receipts_are_rejected() {
    let revision = "a".repeat(64);
    let id = format!("tome-{}", "a".repeat(32));
    let (client, server) = fixture(vec![
        ok(json!({"text":"笔记","filename":"季度.md","revision":revision})),
        response(
            "202 Accepted",
            "application/json",
            r#"{"documentIds":["tome-copy-1"],"operationIds":["queued"]}"#,
        ),
        ok(json!({"ok":true})),
    ])
    .await;
    let page = client.preview_tome("target", "lec_01", &id).await.unwrap();
    assert_eq!(page.shared, None);
    assert_eq!(page.audience_revision, None);
    let receipt = client
        .confirm_tome("target", "lec_01", &id, &page.revision, None)
        .await
        .unwrap();
    assert_eq!(receipt.operation_ids, ["queued"]);
    assert!(receipt.unchanged_document_ids.is_empty());
    assert!(client
        .confirm_tome("target", "lec_01", &id, &page.revision, None)
        .await
        .is_err());
    let requests = server.await.unwrap();
    assert!(body(&requests[1]).get("audienceRevision").is_none());
}

#[tokio::test]
async fn does_not_redirect_a_question_to_a_different_endpoint() {
    let (client,server)=fixture(vec!["HTTP/1.1 307 Temporary Redirect\r\nLocation: /other\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into()]).await;
    let err = client
        .ask_stream("私密问题", &["only".into()], &[], |_| {})
        .await
        .unwrap_err();
    assert!(matches!(err, ZheyeError::Http { status: 307, .. }));
    assert_eq!(server.await.unwrap().len(), 1);
}
