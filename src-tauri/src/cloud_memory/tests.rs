use super::*;
use std::fs;
use zheye_core::sync::SyncStore;

fn bank(id: &str) -> Bank {
    Bank {
        bank_id: id.to_owned(),
        name: "项目".into(),
        memory_count: 3,
        owned: Some(true),
        shared: Some(false),
        can_manage: true,
    }
}

fn scope(kind: Kind) -> Scope {
    Scope {
        kind,
        bank_ids: vec!["lec_home".into()],
        account_key: "acct".into(),
        current: false,
    }
}

#[test]
fn cloud_scope_never_accepts_page_parameters_or_downgrades_reports() {
    for args in [
        json!({"bankIds":["lec_home"],"accountKey":"a","kind":"selected","paths":["本地.md"]}),
        json!({"bankIds":["lec_home"],"accountKey":"a","kind":"memory","paths":[]}),
        json!({"bankIds":["lec_home"],"accountKey":"a","kind":"memory","compare":true}),
    ] {
        assert!(serde_json::from_value::<Scope>(args).is_err())
    }
    let mut target = scope(Kind::Memory);
    let legacy = AskFeatures::default();
    assert!(check_features(&target, legacy, None).is_ok());
    assert!(check_features(&target, legacy, Some("周报")).is_err());
    assert!(check_features(&scope(Kind::Library), legacy, None).is_err());
    target.bank_ids.push("other".into());
    assert!(check_features(&target, legacy, None).is_err());
    assert!(check_features(
        &target,
        AskFeatures {
            strict: true,
            report: true,
            library: false
        },
        Some("月报")
    )
    .is_ok());
}

fn event(name: &str, data: Value) -> AskStreamEvent {
    AskStreamEvent {
        event: name.into(),
        data,
    }
}

#[test]
fn rejects_out_of_scope_incomplete_and_unattributed_answers() {
    let scope = scope(Kind::Library);
    let banks = [bank("lec_home"), bank("other")];
    let mut count = None;
    let mut delta = event("delta", json!({"text":"拒绝"}));
    assert!(check_event(&mut delta, &scope, &banks, &mut count).is_err());
    for row in [
        json!({"index":1,"kind":"memory","bankId":"lec_home","text":"错误类型"}),
        json!({"index":1,"kind":"library","bankId":"other","text":"其他库","filename":"a.pdf","documentId":"id"}),
        json!({"index":2,"kind":"library","bankId":"lec_home","text":"错序"}),
    ] {
        let mut sources = event("sources", json!({"sources":[row]}));
        assert!(check_event(&mut sources, &scope, &banks, &mut count).is_err());
        assert_eq!(count, None);
    }
    let mut empty = event("sources", json!({"sources":[]}));
    check_event(&mut empty, &scope, &banks, &mut count).unwrap();
    assert!(check_event(&mut delta, &scope, &banks, &mut count).is_err());
    assert!(check_event(&mut empty, &scope, &banks, &mut count).is_err());
    assert!(check_event(&mut event("done", json!({})), &scope, &banks, &mut count).is_ok());
}

#[test]
fn source_projection_keeps_file_and_page_without_trusting_remote_paths() {
    let mut event = event(
        "sources",
        json!({"sources":[{
            "bankId":"lec_home","index":1,"kind":"library","documentId":"d",
            "filename":"季度会议.pdf","page":7,"passageIndex":0,"text":"保留原文",
            "accountKey":"fake","path":"其他笔记.md","link":"file:///tmp/test",
            "fileUrl":"https://untrusted.invalid"
        }]}),
    );
    check_event(
        &mut event,
        &scope(Kind::Library),
        &[bank("lec_home")],
        &mut None,
    )
    .unwrap();
    let source = &event.data["sources"][0];
    assert_eq!(source["filename"], "季度会议.pdf");
    assert_eq!(source["text"], "保留原文");
    assert_eq!(source["page"], 7);
    assert_eq!(source["passageIndex"], 0);
    assert_eq!(source["accountKey"], "acct");
    assert_eq!(source["link"], "");
    assert!(source.get("fileUrl").is_none());
    assert!(source.get("path").is_none());
}

#[test]
fn import_confirmations_are_single_use_and_bound_to_a_space() {
    let previews = Previews::default();
    let issue = || {
        *previews.0.lock().unwrap() = Some(PendingCopy {
            token: "yes".into(),
            created: Instant::now(),
            space_id: "space".into(),
            account_key: "user".into(),
            target: bank("target"),
            source: "source".into(),
            document_id: "id".into(),
            hash: "hash".into(),
            path: "笔记.md".into(),
            revision: "v1".into(),
            audience: Some("group".into()),
        });
    };
    issue();
    assert!(previews.consume("other", "yes").is_err());
    issue();
    assert!(previews.consume("space", "no").is_err());
    issue();
    previews.clear();
    assert!(previews.consume("space", "yes").is_err());
    issue();
    assert_eq!(previews.consume("space", "yes").unwrap().revision, "v1");
    assert!(previews.consume("space", "yes").is_err());
}

#[tokio::test]
async fn rejects_pending_or_edited_page_local_account_switch_and_changed_binding() {
    let dir = std::env::temp_dir().join(format!("zheye-cloud-{}", uuid::Uuid::new_v4()));
    let entry = space::create_space(&dir, &dir.join("vault"), None).unwrap();
    let root = PathBuf::from(&entry.path);
    space::set_space_bank_id(&root, "lec_home").unwrap();
    let state = AppState {
        config_dir: dir.clone(),
        spaces: Mutex::new(space::load_registry(&dir).unwrap()),
        prefs: Default::default(),
        indices: Default::default(),
        watchers: Default::default(),
        style_watcher: Default::default(),
        model_store: Default::default(),
        import_previews: Default::default(),
        asks: Default::default(),
        ai_actions: Default::default(),
        agent_pending: Default::default(),
        pat: Mutex::new(Some("A".into())),
        sync_store: SyncStore::open(&dir.join("test.db")).unwrap(),
        sync_lock: Default::default(),
    };
    let access = Access {
        client: MemoryClient::new("http://127.0.0.1:1", "A").unwrap(),
        account_key: "acct".into(),
        pat: "A".into(),
        space_id: entry.id.clone(),
        current: Some("lec_home".into()),
        banks: vec![bank("lec_home")],
        root: root.clone(),
    };
    let path = "中文 笔记.md";
    fs::write(root.join(path), "原文").unwrap();
    let id = pages::document_id_for_path(&root, &entry.id, path).unwrap();
    let hash = vault::read_page(&root, path).unwrap().hash;
    state
        .sync_store
        .enqueue_page_with_doc_id(&entry.id, path, &id, &hash)
        .unwrap();
    assert!(synced_id(&state, &access, path).is_err());
    state
        .sync_store
        .complete_upsert(&entry.id, path, Some(&hash), &hash)
        .unwrap();
    assert_eq!(
        synced_id(&state, &access, path).unwrap(),
        (id.clone(), hash)
    );
    fs::remove_file(root.join(".tome/pages.json")).unwrap();
    assert_eq!(
        local_original(&state, &access, &id, "原文")
            .unwrap()
            .as_deref(),
        Some(path)
    );
    assert!(!root.join(".tome/pages.json").exists());
    fs::write(root.join(path), "后来修改").unwrap();
    assert_eq!(local_original(&state, &access, &id, "原文").unwrap(), None);
    assert!(synced_id(&state, &access, path).is_err());
    let current = Scope {
        current: true,
        ..scope(Kind::Memory)
    };
    assert!(access.verify(&state, &current).await.is_ok());
    assert!(access.bank("revoked").is_err());
    space::set_space_bank_id(&root, "lec_changed").unwrap();
    assert!(access.verify(&state, &current).await.is_err());
    *state.pat.lock().unwrap() = Some("B".into());
    assert!(access.check(&state).is_err());
    drop(state);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn distinguishes_auth_permission_unsupported_and_missing_sources() {
    let http = |status| ZheyeError::Http {
        status,
        message: "FORBIDDEN".into(),
    };
    assert_eq!(memory_error(http(401)).code, "UNAUTHENTICATED");
    assert_eq!(source_error(http(403)).code, "FORBIDDEN");
    assert!(memory_error(http(404)).message.contains("不支持"));
    assert!(source_error(http(404)).message.contains("来源"));
    assert!(memory_error(http(409)).message.contains("预览"));
    assert!(!memory_error(ZheyeError::Network(
        "https://private.invalid/session".into()
    ))
    .message
    .contains("private"));
}
