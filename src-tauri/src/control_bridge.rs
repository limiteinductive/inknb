use crate::state::DesktopState;
use inknb_core::protocol::ControlRequest;
use serde_json::Value;
use tauri::{Emitter, Manager, State};
use tokio::sync::oneshot;

pub struct PendingGuard {
    app: tauri::AppHandle,
    request_id: String,
}

impl PendingGuard {
    pub fn register(
        app: &tauri::AppHandle,
        request_id: String,
    ) -> Result<(Self, oneshot::Receiver<Result<Value, String>>), String> {
        let (sender, receiver) = oneshot::channel();
        app.state::<DesktopState>()
            .pending
            .lock()
            .map_err(|error| error.to_string())?
            .insert(request_id.clone(), sender);
        Ok((
            Self {
                app: app.clone(),
                request_id,
            },
            receiver,
        ))
    }
}

impl Drop for PendingGuard {
    fn drop(&mut self) {
        if let Ok(mut pending) = self.app.state::<DesktopState>().pending.lock() {
            pending.remove(&self.request_id);
        }
    }
}

#[tauri::command]
pub fn complete_control(
    state: State<DesktopState>,
    request_id: String,
    result: Value,
    error: Option<String>,
) -> Result<(), String> {
    if let Some(sender) = state
        .pending
        .lock()
        .map_err(|error| error.to_string())?
        .remove(&request_id)
    {
        let response = match error {
            Some(message) => Err(message),
            None => Ok(result),
        };
        let _ = sender.send(response);
    }
    Ok(())
}

pub async fn dispatch(app: &tauri::AppHandle, request: ControlRequest) -> Result<Value, String> {
    dispatch_to(app, "host", request).await
}

pub async fn dispatch_to(
    app: &tauri::AppHandle,
    label: &str,
    request: ControlRequest,
) -> Result<Value, String> {
    let state = app.state::<DesktopState>();
    if label.starts_with("writing-") {
        tokio::time::timeout(std::time::Duration::from_secs(10), async {
            loop {
                let notification = state.window_ready.notified();
                if state
                    .ready_windows
                    .lock()
                    .map_err(|error| error.to_string())?
                    .contains(label)
                {
                    return Ok::<(), String>(());
                }
                notification.await;
            }
        })
        .await
        .map_err(|_| "The writing window is still opening.")??;
    }
    let dispatch_id = uuid::Uuid::new_v4().to_string();
    let (_guard, receiver) = PendingGuard::register(app, dispatch_id.clone())?;
    let mut forwarded = request;
    forwarded.id = dispatch_id;
    app.emit_to(label, "inknb-control", &forwarded)
        .map_err(|error| error.to_string())?;
    let response = tokio::time::timeout(std::time::Duration::from_secs(25), receiver).await;
    match response {
        Ok(Ok(result)) => result,
        _ => Err("The editor did not respond. Check that its window is ready.".into()),
    }
}
