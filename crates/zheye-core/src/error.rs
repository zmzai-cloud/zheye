use thiserror::Error;

#[derive(Debug, Error)]
pub enum ZheyeError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("invalid path: {0}")]
    InvalidPath(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("invalid name: {0}")]
    InvalidName(String),
    #[error("already exists: {0}")]
    AlreadyExists(String),
    #[error("write conflict: {current_hash}")]
    Conflict {
        current_hash: String,
        conflict_path: String,
    },
    #[error("network error: {0}")]
    Network(String),
    #[error("http {status}: {message}")]
    Http { status: u16, message: String },
}

pub type Result<T> = std::result::Result<T, ZheyeError>;
