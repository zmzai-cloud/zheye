//! Finder can deliver files before the webview starts listening. Keep only local
//! paths in memory until the first item is requested. The webview gets an opaque
//! ID and the imported bytes are exactly those returned for the preview.
use std::collections::VecDeque;
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use objc2_core_foundation::CFData;
use objc2_core_graphics::{CGDataProvider, CGPDFDocument};
use serde::Serialize;
use tauri::{ipc::Response, State, Url};
use zheye_core::import::{self, ImportedPage};

use crate::{AppState, IpcError, IpcResult};

#[derive(Clone, Serialize)]
pub(crate) struct Preview {
    id: String,
    name: String,
}

struct Pdf {
    preview: Preview,
    path: PathBuf,
    snapshot: Mutex<Option<Vec<u8>>>,
}

impl Pdf {
    fn read(&self) -> IpcResult<Vec<u8>> {
        let mut snapshot = self
            .snapshot
            .lock()
            .map_err(|_| IpcError::internal("预览已失效，请从访达重新打开 PDF。"))?;
        if let Some(bytes) = snapshot.as_ref() {
            return Ok(bytes.clone());
        }
        let io_error = |_| IpcError::internal("无法读取 PDF，请检查文件是否存在并允许折页访问。");
        let meta = self.path.metadata().map_err(io_error)?;
        if !meta.is_file() {
            return Err(IpcError::internal("请选择 PDF 文件。"));
        }
        let max = import::MAX_IMPORT_BYTES;
        let too_large = || {
            IpcError::internal(format!(
                "PDF 超过 {} MB，无法预览或导入。",
                max / 1024 / 1024
            ))
        };
        if meta.len() > max as u64 {
            return Err(too_large());
        }
        let mut bytes = Vec::with_capacity(meta.len() as usize);
        File::open(&self.path)
            .map_err(io_error)?
            .take(max as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(io_error)?;
        if bytes.len() > max {
            return Err(too_large());
        }
        if !valid_pdf(&bytes) {
            return Err(IpcError::internal("PDF 文件已损坏或格式无效，请检查原件。"));
        }
        *snapshot = Some(bytes.clone());
        Ok(bytes)
    }

    fn import(&self, root: &Path, parent: Option<&str>) -> IpcResult<ImportedPage> {
        let mut snapshot = self
            .snapshot
            .lock()
            .map_err(|_| IpcError::internal("预览已失效，请从访达重新打开 PDF。"))?;
        let bytes = snapshot
            .as_deref()
            .ok_or_else(|| IpcError::internal("请先预览 PDF。"))?;
        let page = import::import_file(root, parent, &self.preview.name, bytes)?;
        *snapshot = None;
        Ok(page)
    }
}

fn valid_pdf(bytes: &[u8]) -> bool {
    // WebKit also reports a successful load for some malformed documents.
    if !bytes.starts_with(b"%PDF-") || !bytes.windows(5).rev().any(|s| s == b"%%EOF") {
        return false;
    }
    let data = CFData::from_bytes(bytes);
    let Some(provider) = CGDataProvider::with_cf_data(Some(&data)) else {
        return false;
    };
    let Some(doc) = CGPDFDocument::with_provider(Some(&provider)) else {
        return false;
    };
    // WebKit handles password entry for locked documents.
    CGPDFDocument::is_encrypted(Some(&doc)) || CGPDFDocument::number_of_pages(Some(&doc)) > 0
}

#[derive(Default)]
pub(crate) struct PendingPdfs(Mutex<VecDeque<Arc<Pdf>>>);

impl PendingPdfs {
    pub(crate) fn enqueue(&self, urls: Vec<Url>) -> bool {
        let mut pending = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let before = pending.len();
        for url in urls {
            if url.scheme() != "file" {
                continue;
            }
            let Ok(path) = url.to_file_path() else {
                continue;
            };
            if !path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
            {
                continue;
            }
            let Some(name) = path.file_name() else {
                continue;
            };
            pending.push_back(Arc::new(Pdf {
                preview: Preview {
                    id: uuid::Uuid::new_v4().to_string(),
                    name: name.to_string_lossy().into_owned(),
                },
                path,
                snapshot: Mutex::default(),
            }));
        }
        pending.len() > before
    }

    fn current(&self, id: &str) -> IpcResult<Arc<Pdf>> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .front()
            .filter(|pdf| pdf.preview.id == id)
            .cloned()
            .ok_or_else(|| IpcError::internal("预览已关闭，请从访达重新打开 PDF。"))
    }

    fn close(&self, id: &str) {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|pdf| pdf.preview.id != id);
    }
}

#[tauri::command]
pub(crate) fn finder_pdf_list(pending: State<'_, PendingPdfs>) -> Vec<Preview> {
    pending
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .map(|pdf| pdf.preview.clone())
        .collect()
}

#[tauri::command]
pub(crate) async fn finder_pdf_read(
    pending: State<'_, PendingPdfs>,
    id: String,
) -> IpcResult<Response> {
    let pdf = pending.current(&id)?;
    tokio::task::spawn_blocking(move || pdf.read().map(Response::new))
        .await
        .map_err(|_| IpcError::internal("无法读取 PDF。"))?
}

#[tauri::command]
pub(crate) async fn finder_pdf_import(
    pending: State<'_, PendingPdfs>,
    state: State<'_, AppState>,
    id: String,
    space_id: String,
    parent_rel: Option<String>,
) -> IpcResult<ImportedPage> {
    let root = state.space_root(&space_id)?;
    let pdf = pending.current(&id)?;
    let page = tokio::task::spawn_blocking(move || pdf.import(&root, parent_rel.as_deref()))
        .await
        .map_err(|_| IpcError::internal("无法导入 PDF。"))??;
    pending.close(&id);
    state.invalidate_index(&space_id);
    Ok(page)
}

#[tauri::command]
pub(crate) fn finder_pdf_close(pending: State<'_, PendingPdfs>, id: String) {
    pending.close(&id);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn sample() -> Vec<u8> {
        let mut pdf = String::from("%PDF-1.4\n");
        let mut xref = String::from("xref\n0 4\n0000000000 65535 f \n");
        for (i, object) in [
            "/Type /Catalog /Pages 2 0 R",
            "/Type /Pages /Count 1 /Kids [3 0 R]",
            "/Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >>",
        ]
        .iter()
        .enumerate()
        {
            xref.push_str(&format!("{:010} 00000 n \n", pdf.len()));
            pdf.push_str(&format!("{} 0 obj\n<< {object} >>\nendobj\n", i + 1));
        }
        let start = pdf.len();
        format!("{pdf}{xref}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n")
            .into_bytes()
    }

    #[test]
    fn finder_preserves_order_and_stale_ids_cannot_close_reopened_documents() {
        let queue = PendingPdfs::default();
        assert!(!queue.enqueue(vec![
            Url::parse("https://example.org/doc.pdf").unwrap(),
            Url::parse("file:///tmp/other.txt").unwrap(),
        ]));
        let file = Url::from_file_path("/tmp/中文 名称 #1.PDF").unwrap();
        assert!(queue.enqueue(vec![file.clone(), Url::parse("file:///tmp/b.pdf").unwrap()]));
        let (first, second) = {
            let pending = queue.0.lock().unwrap();
            assert_eq!(pending.len(), 2);
            (pending[0].preview.clone(), pending[1].preview.clone())
        };
        assert_eq!(first.name, "中文 名称 #1.PDF");
        assert!(queue.current(&second.id).is_err());
        queue.close(&first.id);
        assert_eq!(queue.current(&second.id).unwrap().preview.name, "b.pdf");
        queue.enqueue(vec![file]);
        queue.close(&second.id);
        queue.close(&first.id);
        assert!(queue.current(&first.id).is_err());
        assert_eq!(queue.0.lock().unwrap().len(), 1);
    }

    #[test]
    fn only_previewed_snapshot_can_be_imported_once() {
        let root = std::env::temp_dir().join(format!("zheye-pdf-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let path = root.join("预览.pdf");
        let queue = PendingPdfs::default();
        queue.enqueue(vec![Url::from_file_path(&path).unwrap()]);
        let pdf = queue.0.lock().unwrap()[0].clone();
        assert!(pdf.read().is_err());
        File::create(&path)
            .unwrap()
            .set_len(import::MAX_IMPORT_BYTES as u64 + 1)
            .unwrap();
        assert!(pdf.read().unwrap_err().message.contains("64 MB"));
        fs::write(&path, b"%PDF-1.4\n%%EOF").unwrap();
        assert!(pdf.read().is_err());
        assert!(pdf.import(&root, None).is_err());

        let original = sample();
        fs::write(&path, &original).unwrap();
        assert_eq!(pdf.read().unwrap(), original);
        fs::write(&path, b"changed").unwrap();
        assert_eq!(pdf.read().unwrap(), original);
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::write(root.join("预览.md"), "original note").unwrap();
        let page = pdf.import(&root, None).unwrap();
        assert_eq!(
            fs::read(root.join(page.original_path.unwrap())).unwrap(),
            original
        );
        assert!(fs::read_to_string(root.join(page.path))
            .unwrap()
            .contains("zheye-source-name: 预览.pdf"));
        assert_eq!(
            fs::read_to_string(root.join("预览.md")).unwrap(),
            "original note"
        );
        assert!(pdf.import(&root, None).is_err());
        fs::remove_dir_all(&root).unwrap();
    }
}
