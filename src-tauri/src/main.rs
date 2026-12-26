use inknb_core::configuration::ConfigurationStore;
use inknb_core::events::EventStore;
use inknb_core::profile::{application_profile, configure_profile};
use inknb_core::protocol::{socket_path, ControlRequest};
use inknb_core::storage::application_directory;
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::sync::Mutex;
use tauri::{Emitter, Manager};

mod activity;
mod asset_protocols;
mod capture;
mod configuration;
mod consumers;
mod control_bridge;
mod control_socket;
mod delivery;
mod documents;
mod images;
mod keyboard;
#[cfg(target_os = "macos")]
mod mac_notifications;
mod menus;
mod preview_assets;
mod preview_window;
mod references;
mod space_windows;
mod state;
mod window_chrome;

pub use control_bridge::dispatch_to;
pub use state::DesktopState;
use window_chrome::WindowChrome;

fn main() {
    let arguments = match configure_profile(std::env::args().skip(1).collect()) {
        Ok(arguments) => arguments,
        Err(error) => {
            eprintln!("{error}");
            std::process::exit(1);
        }
    };
    let mut context = tauri::generate_context!();
    if let Some(profile) = application_profile() {
        context.config_mut().identifier =
            format!("{}.profiles.{profile}", context.config().identifier);
        for window in &mut context.config_mut().app.windows {
            window.incognito = true;
        }
    }
    let directory =
        application_directory().expect("The ink and butter support directory is unavailable.");
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(directory.join("instance.lock"))
        .unwrap();
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        eprintln!("ink and butter is already running.");
        return;
    }
    let socket = socket_path().unwrap();
    if socket.exists() {
        fs::remove_file(&socket).unwrap();
    }
    let listener = std::os::unix::net::UnixListener::bind(&socket)
        .expect("The local control socket could not be opened.");
    fs::set_permissions(&socket, fs::Permissions::from_mode(0o600)).unwrap();
    listener.set_nonblocking(true).unwrap();
    let requested_path = arguments
        .into_iter()
        .find(|argument| !argument.starts_with('-'));
    let events = EventStore::open(&directory).expect("The automation journal could not be opened.");
    events
        .clear_previous_issues()
        .expect("The previous notifications could not be cleared.");
    let configuration = ConfigurationStore::open(&directory)
        .expect("The ink and butter configuration could not be opened.");
    let builder = tauri::Builder::default().plugin(tauri_plugin_dialog::init());
    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_notification::init());
    let app = asset_protocols::register(builder)
        .manage(DesktopState {
            directory,
            persistence: Mutex::new(()),
            configuration: Mutex::new(configuration),
            events: Mutex::new(events),
            active_consumers: Mutex::new(HashMap::new()),
            event_notification: tokio::sync::Notify::new(),
            pending: Mutex::new(HashMap::new()),
            open_path: Mutex::new(requested_path),
            focused_window: Mutex::new(None),
            host_lifecycle: Mutex::new(space_windows::HostLifecycle {
                phase: space_windows::HostPhase::NativeStarting,
                message: None,
            }),
            ready_windows: Mutex::new(HashSet::new()),
            window_ready: tokio::sync::Notify::new(),
            _lock: lock,
        })
        .manage(Mutex::new(HashMap::<String, WindowChrome>::new()))
        .invoke_handler(tauri::generate_handler![
            space_windows::host_lifecycle,
            space_windows::host_request,
            space_windows::host_changed,
            space_windows::space_window_open,
            space_windows::space_window_focused,
            space_windows::space_window_ready,
            space_windows::space_window_control,
            space_windows::request_quit,
            space_windows::host_quit,
            activity::activity_read,
            activity::activity_ack,
            activity::activity_dismiss_all,
            activity::activity_thread_read,
            activity::activity_seed,
            activity::activity_issue,
            activity::activity_background,
            activity::activity_show,
            preview_window::preview_window_open,
            preview_window::preview_window_state,
            preview_window::preview_window_action,
            preview_window::preview_window_result,
            preview_window::preview_window_close,
            window_chrome::window_chrome,
            documents::bootstrap,
            delivery::component_info,
            preview_assets::register_preview,
            preview_assets::register_markdown_preview,
            preview_assets::read_pdf,
            preview_assets::register_pdf,
            capture::preview_capture,
            capture::preview_capture_read,
            capture::document_capture,
            images::image_import,
            images::image_read,
            preview_assets::preview_info,
            preview_assets::preview_file,
            documents::read_document,
            documents::write_recovery,
            documents::publish_events,
            documents::persist_document,
            documents::move_document,
            documents::discard_recovery,
            configuration::configuration_read,
            configuration::configuration_placement,
            configuration::configuration_font_size,
            documents::remember_document,
            documents::store_library,
            documents::allocate_document,
            documents::inspect_files,
            documents::source_fingerprint,
            preview_assets::relative_asset_path,
            preview_assets::preview_assets,
            images::image_copy,
            images::image_export,
            references::open_reference,
            references::link_preview,
            references::editing_action,
            references::clipboard_write,
            delivery::deliver_codex,
            delivery::history_read,
            delivery::revision_read,
            delivery::delivery_receipts,
            delivery::reset_delivery,
            consumers::consumer_statuses,
            control_bridge::complete_control
        ])
        .setup(move |app| {
            activity::start(app.handle())?;
            menus::install(app)?;
            configuration::spawn_watcher(app.handle().clone());
            control_socket::spawn(app.handle().clone(), listener);
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "host" {
                    api.prevent_close();
                }
                if window.label().starts_with("writing-") {
                    api.prevent_close();
                    let _ = window.emit_to(window.label(), "inknb-window-close", ());
                }
            }
            if let tauri::WindowEvent::Destroyed = event {
                window
                    .state::<DesktopState>()
                    .ready_windows
                    .lock()
                    .unwrap()
                    .remove(window.label());
                window
                    .state::<Mutex<HashMap<String, WindowChrome>>>()
                    .lock()
                    .unwrap()
                    .remove(window.label());
                if window.label() == "preview" {
                    let _ = window.emit_to(
                        "host",
                        "inknb-preview-action",
                        json!({ "documentId": null, "action": { "kind": "closed" } }),
                    );
                }
            }
        })
        .build(context)
        .expect("ink and butter could not start.");
    let mut observers: Option<window_chrome::NativeObservers> = None;
    app.run(move |handle, event| match event {
        tauri::RunEvent::Ready => {
            observers = Some(window_chrome::install_observers(handle));
        }
        tauri::RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => {
            let _ = handle.emit_to("host", "inknb-open-default", ());
        }
        tauri::RunEvent::Exit => {
            observers.take();
        }
        tauri::RunEvent::Opened { urls } => {
            if let Some(path) = urls.first().and_then(|url| {
                if url.scheme() == "inknb" && url.host_str() == Some("aside") {
                    return Some(url.to_string());
                }
                url.to_file_path()
                    .ok()
                    .map(|path| path.to_string_lossy().into_owned())
            }) {
                if let Ok(mut pending) = handle.state::<DesktopState>().open_path.lock() {
                    *pending = Some(path.clone());
                }
                let _ = handle.emit_to("host", "inknb-open", path);
            }
        }
        _ => {}
    });
}
