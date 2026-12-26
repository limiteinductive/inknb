use crate::keyboard;
use crate::state::DesktopState;
use inknb_core::configuration::{ConfigurationSnapshot, FontSizeChange, Placement};
use tauri::{Emitter, Manager};

#[tauri::command]
pub fn configuration_read(app: tauri::AppHandle) -> Result<ConfigurationSnapshot, String> {
    let state = app.state::<DesktopState>();
    let mut configuration = state
        .configuration
        .lock()
        .map_err(|error| error.to_string())?;
    let changed = configuration.refresh();
    let snapshot = configuration.snapshot();
    drop(configuration);
    if changed {
        keyboard::apply(&app, &snapshot.effective)?;
        app.emit_to("host", "inknb-configuration", &snapshot)
            .map_err(|error| error.to_string())?;
    }
    Ok(snapshot)
}

#[tauri::command]
pub fn configuration_placement(
    app: tauri::AppHandle,
    placement: Placement,
) -> Result<ConfigurationSnapshot, String> {
    let state = app.state::<DesktopState>();
    let mut configuration = state
        .configuration
        .lock()
        .map_err(|error| error.to_string())?;
    let snapshot = configuration.set_placement(placement)?;
    drop(configuration);
    keyboard::apply(&app, &snapshot.effective)?;
    app.emit_to("host", "inknb-configuration", &snapshot)
        .map_err(|error| error.to_string())?;
    Ok(snapshot)
}

#[tauri::command]
pub fn configuration_font_size(
    app: tauri::AppHandle,
    change: FontSizeChange,
) -> Result<ConfigurationSnapshot, String> {
    let state = app.state::<DesktopState>();
    let mut configuration = state
        .configuration
        .lock()
        .map_err(|error| error.to_string())?;
    let snapshot = configuration.change_font_size(change)?;
    drop(configuration);
    keyboard::apply(&app, &snapshot.effective)?;
    app.emit_to("host", "inknb-configuration", &snapshot)
        .map_err(|error| error.to_string())?;
    Ok(snapshot)
}

pub fn spawn_watcher(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_millis(500));
        loop {
            interval.tick().await;
            let _ = configuration_read(app.clone());
        }
    });
}
