use crate::state::DesktopState;
use inknb_core::events::ConsumerStatus;
use std::collections::HashSet;
use tauri::{Emitter, Manager, State};

pub struct ActiveConsumerGuard {
    app: tauri::AppHandle,
    name: String,
}

impl ActiveConsumerGuard {
    pub fn register(app: tauri::AppHandle, name: String) -> Self {
        if let Ok(mut active) = app.state::<DesktopState>().active_consumers.lock() {
            *active.entry(name.clone()).or_insert(0) += 1;
        }
        let _ = app.emit("inknb-consumers", ());
        Self { app, name }
    }
}

impl Drop for ActiveConsumerGuard {
    fn drop(&mut self) {
        let disconnected = if let Ok(mut active) =
            self.app.state::<DesktopState>().active_consumers.lock()
        {
            match active.get_mut(&self.name) {
                Some(count) if *count > 1 => {
                    *count -= 1;
                    false
                }
                Some(_) => {
                    active.remove(&self.name);
                    true
                }
                None => false,
            }
        } else {
            false
        };
        if disconnected {
            if let Ok(store) = self.app.state::<DesktopState>().events.lock() {
                let _ = store.mark_consumer_disconnected(&self.name);
            }
        }
        let _ = self.app.emit("inknb-consumers", ());
    }
}

pub fn read_consumer_statuses(state: &DesktopState) -> Result<Vec<ConsumerStatus>, String> {
    let active: HashSet<String> = state
        .active_consumers
        .lock()
        .map_err(|error| error.to_string())?
        .keys()
        .cloned()
        .collect();
    state
        .events
        .lock()
        .map_err(|error| error.to_string())?
        .consumer_statuses(&active)
}

pub fn matching_hook_consumers(
    consumers: &[ConsumerStatus],
    document_id: Option<&str>,
    event_kind: Option<&str>,
) -> Vec<ConsumerStatus> {
    consumers
        .iter()
        .filter(|consumer| {
            if let (Some(doc), Some(filter)) = (document_id, consumer.document_id) {
                if filter.to_string() != doc {
                    return false;
                }
            }
            if let Some(kind) = event_kind {
                if !consumer.kinds.is_empty() && !consumer.kinds.iter().any(|item| item == kind) {
                    return false;
                }
            }
            consumer.connected
                || consumer.state == "retrying"
                || consumer.state == "failed"
                || consumer.error.is_some()
                || consumer.dead_letters > 0
        })
        .cloned()
        .collect()
}

#[tauri::command]
pub fn consumer_statuses(state: State<DesktopState>) -> Result<Vec<ConsumerStatus>, String> {
    read_consumer_statuses(&state)
}
