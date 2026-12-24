//! 折页 core: local-first spaces, vault, search and future memory sync.
//!
//! This crate has no UI or Tauri dependencies so every behavior can be tested
//! with `cargo test` against temporary directories.

pub mod agent_ipc;
pub mod auth;
pub mod bookmarks;
pub mod cards;
pub mod database;
pub mod error;
pub mod export;
pub mod history;
pub mod i18n;
pub mod import;
pub mod links;
pub mod memory;
pub mod onboarding;
pub mod pages;
pub mod pins;
pub mod prefs;
pub mod readonly;
pub mod search;
pub mod space;
pub mod style;
pub mod sync;
pub mod templates;
pub mod trash;
pub mod util;
pub mod vault;
pub mod whiteboard;

pub use error::{Result, ZheyeError};
