use std::fs;
use std::io::Write;
use std::process::{Command, Stdio};

use serde_json::{json, Value};

#[test]
fn mcp_stdio_lists_tools_and_operates_on_pages() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let space = dir.path().join("Space");
    fs::create_dir_all(home.join("tome")).unwrap();
    fs::create_dir_all(space.join(".tome")).unwrap();
    fs::write(space.join("A.md"), "# Alpha\n\nhello mcp\n").unwrap();
    fs::write(
        home.join("tome/spaces.json"),
        json!({
            "version": 1,
            "activeSpaceId": "sp_test",
            "spaces": [{
                "id": "sp_test",
                "path": space.to_string_lossy(),
                "name": "Test",
                "icon": null,
                "color": null,
                "createdAtMs": 1
            }]
        })
        .to_string(),
    )
    .unwrap();

    let requests = [
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}),
        json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
        json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
        json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"read_page","arguments":{"path":"A.md"}}}),
        json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"search_pages","arguments":{"query":"mcp"}}}),
        json!({"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"write_page","arguments":{"path":"A.md","content":"appended by mcp","mode":"append"}}}),
        json!({"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"outline","arguments":{"path":"A.md"}}}),
        json!({"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"write_page","arguments":{"path":"../escape.md","content":"nope"}}}),
    ];
    let input = requests
        .iter()
        .map(Value::to_string)
        .collect::<Vec<_>>()
        .join("\n")
        + "\n";
    let mut child = Command::new(env!("CARGO_BIN_EXE_zheye"))
        .arg("mcp")
        .env_remove("ZHEYE_HOME")
        .env("TOME_HOME", home.join("tome"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .as_mut()
        .unwrap()
        .write_all(input.as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let lines: Vec<Value> = String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    // Notifications get no response: 8 requests with ids, 7 responses.
    assert_eq!(lines.len(), 7);
    assert_eq!(lines[0]["result"]["serverInfo"]["name"], "zheye");
    let tools: Vec<&str> = lines[1]["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    assert_eq!(
        tools,
        vec![
            "list_tree",
            "search_pages",
            "read_page",
            "outline",
            "write_page",
            "ask"
        ]
    );
    let read_text = lines[2]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(read_text.contains("hello mcp"));
    assert!(!lines[2]["result"]["isError"].as_bool().unwrap());
    let search_text = lines[3]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(search_text.contains("A.md"));
    assert_eq!(lines[4]["result"]["isError"], false);
    let outline_text = lines[5]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(outline_text.contains("Alpha"));
    let bad = &lines[6]["result"];
    assert_eq!(bad["isError"], true);
    assert!(bad["content"][0]["text"].as_str().unwrap().contains("路径"));
    let disk = fs::read_to_string(space.join("A.md")).unwrap();
    assert!(disk.contains("hello mcp"));
    assert!(disk.contains("appended by mcp"));
}
