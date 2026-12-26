use crate::space_windows;
use crate::state::DesktopState;
use inknb_core::configuration::ConfigurationSnapshot;
use inknb_core::events::EventInput;
use inknb_core::profile::application_profile;
use inknb_core::protocol::socket_path;
use inknb_core::storage::{
    atomic_write, file_hash, load_document, recovery_path, save_document, sidecar_path,
    store_recovery, LoadedDocument, SavedDocument, Snapshot,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{Manager, State};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    configuration: ConfigurationSnapshot,
    recovery: Option<Snapshot>,
    recoveries: Vec<Snapshot>,
    library: Option<Value>,
    last_path: Option<String>,
    requested_path: Option<String>,
    command_path: String,
    codex_path: Option<String>,
    socket_path: String,
    profile: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DocumentFormat {
    Text,
    Markdown,
    Html,
    Latex,
}

#[tauri::command]
pub fn bootstrap(state: State<DesktopState>) -> Result<Bootstrap, String> {
    *state
        .host_lifecycle
        .lock()
        .map_err(|error| error.to_string())? = space_windows::HostLifecycle {
        phase: space_windows::HostPhase::LoadingDocuments,
        message: Some("Reading saved documents".into()),
    };
    inknb_core::storage::recover_move(&state.directory)?;
    let read = |name: &str| -> Result<Option<Value>, String> {
        let path = state.directory.join(name);
        if !path.exists() {
            return Ok(None);
        }
        serde_json::from_slice(&fs::read(path).map_err(|error| error.to_string())?)
            .map(Some)
            .map_err(|error| format!("Could not read {name}: {error}"))
    };
    let mut recovery: Option<Snapshot> = read("recovery.json")?
        .map(serde_json::from_value)
        .transpose()
        .map_err(|error| error.to_string())?;
    if let Some(snapshot) = &recovery {
        store_recovery(&state.directory, snapshot)?;
        fs::rename(
            state.directory.join("recovery.json"),
            state.directory.join("recovery-migrated.json"),
        )
        .map_err(|error| error.to_string())?;
    }
    let mut recoveries = Vec::new();
    let recovery_directory = state.directory.join("recoveries");
    if recovery_directory.exists() {
        for entry in fs::read_dir(&recovery_directory).map_err(|error| error.to_string())? {
            let path = entry.map_err(|error| error.to_string())?.path();
            if path.extension().and_then(|extension| extension.to_str()) != Some("json") {
                continue;
            }
            let snapshot = serde_json::from_slice::<Snapshot>(
                &fs::read(path).map_err(|error| error.to_string())?,
            )
            .map_err(|error| error.to_string())?;
            recoveries.push(snapshot);
        }
    }
    let committed = state
        .events
        .lock()
        .map_err(|error| error.to_string())?
        .committed_snapshots()?;
    for snapshot in committed {
        recoveries
            .retain(|previous| previous.metadata["documentId"] != snapshot.metadata["documentId"]);
        recoveries.push(snapshot);
    }
    for snapshot in &mut recoveries {
        if let Some(path) = &snapshot.path {
            let new_hash = inknb_core::storage::fingerprint(snapshot.text.as_bytes());
            let mut metadata = snapshot.metadata.clone();
            metadata["documentHash"] = json!(new_hash);
            let new_sidecar_hash = inknb_core::storage::fingerprint(
                &serde_json::to_vec_pretty(&metadata).map_err(|error| error.to_string())?,
            );
            let actual_hash = file_hash(Path::new(path))?;
            let actual_sidecar_hash = file_hash(&sidecar_path(Path::new(path)))?;
            if actual_hash.as_ref() == Some(&new_hash) {
                snapshot.base_text = Some(snapshot.text.clone());
            }
            if actual_hash.as_ref() == Some(&new_hash)
                && actual_sidecar_hash.as_ref() == Some(&new_sidecar_hash)
            {
                if let Some(event) = &snapshot.save_event {
                    state
                        .events
                        .lock()
                        .map_err(|error| error.to_string())?
                        .append(std::slice::from_ref(event))?;
                }
            }
            if (actual_hash == snapshot.expected_hash || actual_hash.as_ref() == Some(&new_hash))
                && (actual_sidecar_hash == snapshot.expected_sidecar_hash
                    || actual_sidecar_hash.as_ref() == Some(&new_sidecar_hash))
            {
                snapshot.expected_hash = actual_hash;
                snapshot.expected_sidecar_hash = actual_sidecar_hash;
            }
        }
        state
            .events
            .lock()
            .map_err(|error| error.to_string())?
            .commit_snapshot(snapshot)?;
    }
    recovery = recovery.and_then(|legacy| {
        recoveries
            .iter()
            .find(|snapshot| snapshot.metadata["documentId"] == legacy.metadata["documentId"])
            .cloned()
    });
    let stored_path = read("workspace.json")?.and_then(|value| value.as_str().map(String::from));
    let requested_path = state
        .open_path
        .lock()
        .map_err(|error| error.to_string())?
        .take();
    let executable = std::env::current_exe().map_err(|error| error.to_string())?;
    let mut library = read("library.json")?;
    if let Some(documents) = library
        .as_mut()
        .and_then(|library| library["documents"].as_array_mut())
    {
        for document in documents {
            if document.get("modifiedAt").is_some() {
                continue;
            }
            let modified_at = document["path"]
                .as_str()
                .and_then(|path| fs::metadata(path).ok())
                .and_then(|metadata| metadata.modified().ok())
                .and_then(|modified| modified.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|duration| duration.as_secs_f64() * 1000.0)
                .unwrap_or(0.0);
            document["modifiedAt"] = json!(modified_at);
        }
    }
    Ok(Bootstrap {
        configuration: state
            .configuration
            .lock()
            .map_err(|error| error.to_string())?
            .snapshot(),
        recovery,
        recoveries,
        library,
        last_path: requested_path.clone().or(stored_path),
        requested_path,
        command_path: executable
            .with_file_name("inknb")
            .to_string_lossy()
            .into_owned(),
        codex_path: find_executable("codex"),
        socket_path: socket_path()?.to_string_lossy().into_owned(),
        profile: application_profile().map(str::to_owned),
    })
}

fn find_executable(name: &str) -> Option<String> {
    let mut directories: Vec<PathBuf> =
        std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).collect();
    directories.extend([
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ]);
    if let Some(home_directory) = dirs::home_dir() {
        directories.push(home_directory.join(".local/bin"));
    }
    directories
        .into_iter()
        .map(|directory| directory.join(name))
        .find(|path| path.is_file())
        .map(|path| path.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn read_document(path: String) -> Result<LoadedDocument, String> {
    tauri::async_runtime::spawn_blocking(move || load_document(Path::new(&path)))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn write_recovery(app: tauri::AppHandle, snapshot: Snapshot) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<DesktopState>();
        let _guard = state
            .persistence
            .lock()
            .map_err(|error| error.to_string())?;
        state
            .events
            .lock()
            .map_err(|error| error.to_string())?
            .commit_snapshot(&snapshot)?;
        state.event_notification.notify_waiters();
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn persist_document(
    app: tauri::AppHandle,
    snapshot: Snapshot,
) -> Result<SavedDocument, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<DesktopState>();
        let _guard = state
            .persistence
            .lock()
            .map_err(|error| error.to_string())?;
        state
            .events
            .lock()
            .map_err(|error| error.to_string())?
            .commit_snapshot(&snapshot)?;
        let saved = save_document(&state.directory, &snapshot)?;
        state
            .events
            .lock()
            .map_err(|error| error.to_string())?
            .forget_snapshot(
                snapshot.metadata["documentId"]
                    .as_str()
                    .ok_or("The document needs an identity.")?,
            )?;
        state.event_notification.notify_waiters();
        Ok(saved)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn publish_events(
    app: tauri::AppHandle,
    events: Vec<EventInput>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<DesktopState>();
        state
            .events
            .lock()
            .map_err(|error| error.to_string())?
            .append(&events)?;
        state.event_notification.notify_waiters();
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn move_document(
    app: tauri::AppHandle,
    snapshot: Snapshot,
    destination: String,
    assets: Vec<String>,
    event: EventInput,
) -> Result<SavedDocument, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<DesktopState>();
        let _guard = state
            .persistence
            .lock()
            .map_err(|error| error.to_string())?;
        let saved = inknb_core::storage::move_document(
            &state.directory,
            &snapshot,
            Path::new(&destination),
            &assets,
            event,
        )?;
        state.event_notification.notify_waiters();
        Ok(saved)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn discard_recovery(app: tauri::AppHandle, document_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<DesktopState>();
        let _guard = state
            .persistence
            .lock()
            .map_err(|error| error.to_string())?;
        let path = recovery_path(&state.directory, &json!({"documentId": document_id}))?;
        if path.exists() {
            fs::remove_file(path).map_err(|error| error.to_string())?;
        }
        state
            .events
            .lock()
            .map_err(|error| error.to_string())?
            .forget_snapshot(&document_id)?;
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn store_library(app: tauri::AppHandle, library: Value) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<DesktopState>();
        atomic_write(
            &state.directory.join("library.json"),
            &serde_json::to_vec_pretty(&library).map_err(|error| error.to_string())?,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn allocate_document(
    state: State<DesktopState>,
    document_id: String,
    format: DocumentFormat,
) -> Result<String, String> {
    let identity = uuid::Uuid::parse_str(&document_id).map_err(|error| error.to_string())?;
    let extension = match format {
        DocumentFormat::Text => "txt",
        DocumentFormat::Markdown => "md",
        DocumentFormat::Html => "html",
        DocumentFormat::Latex => "tex",
    };
    let directory = state.directory.join("documents");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory
        .join(format!("{identity}.{extension}"))
        .to_string_lossy()
        .into_owned())
}

#[tauri::command]
pub fn remember_document(state: State<DesktopState>, path: Option<String>) -> Result<(), String> {
    atomic_write(
        &state.directory.join("workspace.json"),
        &serde_json::to_vec(&path).map_err(|error| error.to_string())?,
    )
}

#[tauri::command]
pub async fn inspect_files(
    path: Option<String>,
    sources: Vec<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let document = path
            .map(|path| -> Result<Value, String> {
                Ok(json!({
                    "hash": file_hash(Path::new(&path))?,
                    "sidecarHash": file_hash(&sidecar_path(Path::new(&path)))?
                }))
            })
            .transpose()?;
        let mut fingerprints = HashMap::new();
        for source in sources {
            fingerprints.insert(source.clone(), file_hash(Path::new(&source))?);
        }
        Ok(json!({"document": document, "sources": fingerprints}))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn source_fingerprint(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        file_hash(Path::new(&path))?.ok_or("This source file no longer exists.".into())
    })
    .await
    .map_err(|error| error.to_string())?
}
