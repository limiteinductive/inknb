use crate::images;
use base64::Engine;
use inknb_core::storage::{application_directory, atomic_write};
use serde::Deserialize;
use serde_json::{json, Value};
use std::fs;
use std::sync::{Arc, Mutex};
use tauri::Manager;
use tokio::sync::oneshot;

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CaptureRectangle {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

#[tauri::command]
pub async fn document_capture(
    window: tauri::WebviewWindow,
    rectangle: CaptureRectangle,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("Choose a region in the document window.".into());
    }
    let bytes = capture_window(window.app_handle(), window.label(), Some(rectangle)).await?;
    images::image_import(
        base64::engine::general_purpose::STANDARD.encode(bytes),
        "Selected region.png".into(),
    )
}

#[tauri::command]
pub async fn preview_capture(
    window: tauri::WebviewWindow,
    artifact_id: String,
    rectangle: CaptureRectangle,
) -> Result<Value, String> {
    inknb_core::previews::load(&application_directory()?, &artifact_id)?;
    let bytes = capture_window(window.app_handle(), window.label(), Some(rectangle)).await?;
    let identity = inknb_core::storage::fingerprint(&bytes);
    let directory = application_directory()?.join("preview-captures");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    atomic_write(&directory.join(format!("{identity}.png")), &bytes)?;
    Ok(json!({
        "id": identity,
        "width": u32::from_be_bytes(bytes[16..20].try_into().unwrap()),
        "height": u32::from_be_bytes(bytes[20..24].try_into().unwrap()),
    }))
}

#[tauri::command]
pub fn preview_capture_read(capture_id: String) -> Result<String, String> {
    if capture_id.len() != 64 || !capture_id.bytes().all(|value| value.is_ascii_hexdigit()) {
        return Err("Use a preview capture identity.".into());
    }
    let bytes = fs::read(
        application_directory()?
            .join("preview-captures")
            .join(format!("{capture_id}.png")),
    )
    .map_err(|error| error.to_string())?;
    if inknb_core::storage::fingerprint(&bytes) != capture_id {
        return Err("The preview capture changed.".into());
    }
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

pub async fn capture_window(
    app: &tauri::AppHandle,
    label: &str,
    rectangle: Option<CaptureRectangle>,
) -> Result<Vec<u8>, String> {
    use block2::RcBlock;
    use objc2::MainThreadOnly;
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
    use objc2_foundation::{NSDictionary, NSError};
    use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};

    let window = app
        .get_webview_window(label)
        .ok_or("The editor window is closed.")?;
    let (sender, receiver) = oneshot::channel();
    let sender = Arc::new(Mutex::new(Some(sender)));
    window
        .with_webview(move |platform| {
            let completion = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
                let result = if !error.is_null() || image.is_null() {
                    Err("The system could not capture this window.".into())
                } else {
                    unsafe { (&*image).TIFFRepresentation() }
                        .and_then(|data| NSBitmapImageRep::imageRepWithData(&data))
                        .and_then(|bitmap| unsafe {
                            bitmap.representationUsingType_properties(
                                NSBitmapImageFileType::PNG,
                                &NSDictionary::new(),
                            )
                        })
                        .map(|data| data.to_vec())
                        .ok_or("The screenshot could not be encoded.".into())
                };
                if let Ok(mut pending) = sender.lock() {
                    if let Some(sender) = pending.take() {
                        let _ = sender.send(result);
                    }
                }
            });
            let webview = unsafe { &*(platform.inner() as *mut WKWebView) };
            let configuration = unsafe { WKSnapshotConfiguration::new(webview.mtm()) };
            unsafe {
                configuration.setAfterScreenUpdates(true);
            }
            if let Some(rectangle) = rectangle {
                let bounds = webview.bounds();
                if [
                    rectangle.left,
                    rectangle.top,
                    rectangle.width,
                    rectangle.height,
                ]
                .iter()
                .any(|value| !value.is_finite())
                    || rectangle.left < 0.0
                    || rectangle.top < 0.0
                    || rectangle.width < 1.0
                    || rectangle.height < 1.0
                    || rectangle.left + rectangle.width > bounds.size.width + 0.01
                    || rectangle.top + rectangle.height > bounds.size.height + 0.01
                {
                    completion.call((std::ptr::null_mut(), std::ptr::null_mut()));
                    return;
                }
                unsafe {
                    configuration.setRect(objc2_foundation::NSRect::new(
                        objc2_foundation::NSPoint::new(rectangle.left, rectangle.top),
                        objc2_foundation::NSSize::new(rectangle.width, rectangle.height),
                    ));
                }
            }
            unsafe {
                webview.takeSnapshotWithConfiguration_completionHandler(
                    Some(&configuration),
                    &completion,
                );
            }
        })
        .map_err(|error| error.to_string())?;
    tokio::time::timeout(std::time::Duration::from_secs(10), receiver)
        .await
        .map_err(|_| "The screenshot timed out.".to_string())?
        .map_err(|error| error.to_string())?
}
