use crate::state::DesktopState;
use inknb_core::history::{HistoryPage, HistoryQuery, HistoryRevision, RevisionQuery};
use inknb_core::storage::application_directory;
use std::collections::HashMap;
use std::path::Path;
use tauri::{Manager, State};

#[tauri::command]
pub async fn component_info(
    bundle_id: String,
) -> Result<inknb_core::components::RegisteredComponent, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let directory = application_directory()?;
        let bundle = inknb_core::components::load(&directory, &bundle_id)?;
        Ok(inknb_core::components::RegisteredComponent {
            bundle_id,
            manifest: bundle.manifest,
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn deliver_codex(
    app: tauri::AppHandle,
    request_id: String,
    command_path: String,
    session_id: String,
    message: String,
) -> Result<(), String> {
    uuid::Uuid::parse_str(&request_id).map_err(|_| "Invalid work request identity.")?;
    if !Path::new(&command_path).is_absolute() || !Path::new(&command_path).is_file() {
        return Err("The agent must reconnect using its installed Codex executable.".into());
    }
    uuid::Uuid::parse_str(&session_id)
        .map_err(|_| "The agent must reconnect using its current session identity.")?;
    let state = app.state::<DesktopState>();
    let receipt = state
        .events
        .lock()
        .map_err(|error| error.to_string())?
        .begin_delivery(&request_id)?;
    if receipt == "queued" {
        return Ok(());
    }
    if receipt != "new" {
        return Err(
            "Delivery is unconfirmed. The agent must reconcile this request before retrying."
                .into(),
        );
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut started = None;
        let mut failure = String::new();
        for attempt in 0..3 {
            match std::process::Command::new(&command_path)
                .args(["queue", "--thread", &session_id, "--message", &message])
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .spawn()
            {
                Ok(child) => {
                    started = Some(child);
                    break;
                }
                Err(error) => {
                    failure = error.to_string();
                    if !matches!(
                        error.kind(),
                        std::io::ErrorKind::Interrupted | std::io::ErrorKind::WouldBlock
                    ) {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(250 * (attempt + 1)));
                }
            }
        }
        let state = app.state::<DesktopState>();
        let Some(mut child) = started else {
            state
                .events
                .lock()
                .map_err(|error| error.to_string())?
                .finish_delivery(&request_id, "unstarted")?;
            return Err(format!("The agent transport could not start: {failure}"));
        };
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        let mut timed_out = false;
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Err(_) => {
                    let _ = child.kill();
                    break;
                }
                Ok(None) if std::time::Instant::now() >= deadline => {
                    timed_out = true;
                    let _ = child.kill();
                    break;
                }
                Ok(None) => std::thread::sleep(std::time::Duration::from_millis(50)),
            }
        }
        if timed_out {
            drop(child.stdout.take());
            drop(child.stderr.take());
        }
        let output = child.wait_with_output();
        let queued = output
            .as_ref()
            .map(|result| result.status.success())
            .unwrap_or(false);
        state
            .events
            .lock()
            .map_err(|error| error.to_string())?
            .finish_delivery(&request_id, if queued { "queued" } else { "uncertain" })?;
        if queued {
            return Ok(());
        }
        if timed_out {
            return Err(
                "The transport timed out. The agent must reconcile this request before retrying."
                    .into(),
            );
        }
        let detail = output
            .map(|output| {
                String::from_utf8_lossy(&output.stderr)
                    .chars()
                    .take(1200)
                    .collect::<String>()
            })
            .unwrap_or_else(|error| error.to_string());
        Err(format!(
            "Delivery needs reconciliation by the agent: {detail}"
        ))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn history_read(
    state: State<DesktopState>,
    query: HistoryQuery,
) -> Result<HistoryPage, String> {
    state
        .events
        .lock()
        .map_err(|error| error.to_string())?
        .read_history(&query)
}

#[tauri::command]
pub fn revision_read(
    state: State<DesktopState>,
    query: RevisionQuery,
) -> Result<HistoryRevision, String> {
    state
        .events
        .lock()
        .map_err(|error| error.to_string())?
        .read_revision(&query)
}

#[tauri::command]
pub fn delivery_receipts(
    state: State<DesktopState>,
    requests: Vec<String>,
) -> Result<HashMap<String, Option<String>>, String> {
    let store = state.events.lock().map_err(|error| error.to_string())?;
    requests
        .into_iter()
        .map(|identity| store.delivery(&identity).map(|receipt| (identity, receipt)))
        .collect()
}

#[tauri::command]
pub fn reset_delivery(state: State<DesktopState>, request_id: String) -> Result<(), String> {
    state
        .events
        .lock()
        .map_err(|error| error.to_string())?
        .finish_delivery(&request_id, "unstarted")
}
