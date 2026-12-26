use crate::space_windows;
use inknb_core::configuration::ConfigurationStore;
use inknb_core::events::EventStore;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::path::PathBuf;
use std::sync::Mutex;
use tokio::sync::oneshot;

pub type PendingResult = oneshot::Sender<Result<Value, String>>;

pub struct DesktopState {
    pub directory: PathBuf,
    pub persistence: Mutex<()>,
    pub configuration: Mutex<ConfigurationStore>,
    pub events: Mutex<EventStore>,
    pub active_consumers: Mutex<HashMap<String, usize>>,
    pub event_notification: tokio::sync::Notify,
    pub pending: Mutex<HashMap<String, PendingResult>>,
    pub open_path: Mutex<Option<String>>,
    pub focused_window: Mutex<Option<String>>,
    pub host_lifecycle: Mutex<space_windows::HostLifecycle>,
    pub ready_windows: Mutex<HashSet<String>>,
    pub window_ready: tokio::sync::Notify,
    pub _lock: File,
}
