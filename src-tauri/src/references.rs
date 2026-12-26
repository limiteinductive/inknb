use crate::control_bridge::dispatch_to;
use inknb_core::protocol::ControlRequest;
use serde::Deserialize;
use serde_json::json;
use std::path::Path;

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum EditingAction {
    Undo,
    Redo,
    Cut,
    Copy,
    Paste,
    SelectAll,
}

#[tauri::command]
pub fn clipboard_write(text: String) -> Result<(), String> {
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};
    use objc2_foundation::NSString;

    let pasteboard = NSPasteboard::generalPasteboard();
    pasteboard.clearContents();
    let written =
        unsafe { pasteboard.setString_forType(&NSString::from_str(&text), NSPasteboardTypeString) };
    if !written {
        return Err("macOS could not copy this text.".into());
    }
    Ok(())
}

#[tauri::command]
pub fn editing_action(window: tauri::WebviewWindow, action: EditingAction) -> Result<(), String> {
    window
        .with_webview(move |_| {
            let main_thread = objc2::MainThreadMarker::new().unwrap();
            let application = objc2_app_kit::NSApplication::sharedApplication(main_thread);
            let selector = match action {
                EditingAction::Undo => objc2::sel!(undo:),
                EditingAction::Redo => objc2::sel!(redo:),
                EditingAction::Cut => objc2::sel!(cut:),
                EditingAction::Copy => objc2::sel!(copy:),
                EditingAction::Paste => objc2::sel!(paste:),
                EditingAction::SelectAll => objc2::sel!(selectAll:),
            };
            unsafe {
                application.sendAction_to_from(selector, None, None);
            }
        })
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn link_preview(reference: String) -> Result<String, String> {
    let destination = tauri::Url::parse(&reference).map_err(|error| error.to_string())?;
    if !matches!(destination.scheme(), "http" | "https")
        || !destination.username().is_empty()
        || destination.password().is_some()
    {
        return Err("This link has no web preview.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::Read;
        use std::process::{Command, Stdio};

        let mut child = Command::new("/usr/bin/curl")
            .args([
                "--disable",
                "--silent",
                "--fail",
                "--location",
                "--max-redirs",
                "3",
                "--max-time",
                "6",
                "--proto",
                "=http,https",
                "--proto-redir",
                "=http,https",
                "--user-agent",
                "InkAndButter/0.5 LinkPreview",
                "--url",
                &reference,
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| error.to_string())?;
        let mut bytes = Vec::new();
        let read = child
            .stdout
            .take()
            .ok_or("The preview could not be read.")?
            .take(262144)
            .read_to_end(&mut bytes);
        if bytes.len() == 262144 || read.is_err() {
            let _ = child.kill();
        }
        let status = child.wait().map_err(|error| error.to_string())?;
        read.map_err(|error| error.to_string())?;
        if !status.success() && bytes.len() < 262144 {
            return Err("The preview is unavailable.".into());
        }
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn open_reference(
    app: tauri::AppHandle,
    document_path: Option<String>,
    reference: String,
) -> Result<(), String> {
    if let Ok(url) = tauri::Url::parse(&reference) {
        if url.scheme() == "inknb" && matches!(url.host_str(), Some("document" | "aside")) {
            let parts: Vec<_> = url.path().trim_matches('/').split('/').collect();
            let document_id = parts
                .first()
                .ok_or("The document link is incomplete.")?
                .parse::<uuid::Uuid>()
                .map_err(|error| error.to_string())?;
            let (method, parameters) = if url.host_str() == Some("aside") && parts.len() == 2 {
                let thread_id = parts[1]
                    .parse::<uuid::Uuid>()
                    .map_err(|error| error.to_string())?;
                (
                    "aside_open",
                    json!({ "documentId": document_id, "threadId": thread_id }),
                )
            } else if url.host_str() == Some("document") && parts.len() == 1 {
                ("document_activate", json!({ "documentId": document_id }))
            } else {
                return Err("The document link is incomplete.".into());
            };
            dispatch_to(
                &app,
                "host",
                ControlRequest {
                    agent_id: None,
                    version: 1,
                    id: uuid::Uuid::new_v4().to_string(),
                    method: method.into(),
                    params: parameters,
                },
            )
            .await?;
            return Ok(());
        }
    }
    let destination = match tauri::Url::parse(&reference) {
        Ok(url) if matches!(url.scheme(), "http" | "https" | "codex" | "claude") => {
            url.to_string()
        }
        Ok(_) => return Err("This link type cannot be opened from ink and butter.".into()),
        Err(_) => {
            let decoded = percent_encoding::percent_decode_str(&reference)
                .decode_utf8()
                .map_err(|error| error.to_string())?;
            let path = Path::new(decoded.as_ref());
            let path = if path.is_absolute() {
                path.to_path_buf()
            } else {
                Path::new(
                    document_path
                        .as_ref()
                        .ok_or("Save the document before opening relative sources.")?,
                )
                .parent()
                .ok_or("The document has no parent directory.")?
                .join(path)
            };
            path.canonicalize()
                .map_err(|error| error.to_string())?
                .to_string_lossy()
                .into_owned()
        }
    };
    let status = std::process::Command::new("/usr/bin/open")
        .args(["--", &destination])
        .status()
        .map_err(|error| error.to_string())?;
    if !status.success() {
        return Err("macOS could not open this reference.".into());
    }
    Ok(())
}
