use crate::capture::capture_window;
use crate::configuration::configuration_read;
use crate::consumers::{matching_hook_consumers, read_consumer_statuses, ActiveConsumerGuard};
use crate::control_bridge::dispatch;
use crate::keyboard;
use crate::space_windows;
use crate::state::DesktopState;
use base64::Engine;
use inknb_core::configuration::Configuration;
use inknb_core::events::{ConsumerStatusUpdate, DeadLetterInput, EventQuery};
use inknb_core::protocol::{socket_path, ControlRequest, ControlResponse};
use inknb_core::storage::application_directory;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;
use tauri::{Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

pub fn spawn(app: tauri::AppHandle, listener: std::os::unix::net::UnixListener) {
    tauri::async_runtime::spawn(async move {
        let listener = tokio::net::UnixListener::from_std(listener).unwrap();
        while let Ok((stream, _)) = listener.accept().await {
            let credentials = stream.peer_cred();
            if credentials
                .map(|credentials| credentials.uid() != unsafe { libc::geteuid() })
                .unwrap_or(true)
            {
                continue;
            }
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                let _ = serve_connection(handle, stream).await;
            });
        }
    });
}

async fn write_control(
    writer: &mut tokio::net::unix::OwnedWriteHalf,
    response: ControlResponse,
) -> Result<(), String> {
    let mut bytes = serde_json::to_vec(&response).map_err(|error| error.to_string())?;
    bytes.push(b'\n');
    tokio::time::timeout(std::time::Duration::from_secs(10), writer.write_all(&bytes))
        .await
        .map_err(|_| "The control client stopped reading.")?
        .map_err(|error| error.to_string())
}

async fn serve_connection(
    app: tauri::AppHandle,
    stream: tokio::net::UnixStream,
) -> Result<(), String> {
    let (reader, mut writer) = stream.into_split();
    let mut line = String::new();
    tokio::time::timeout(
        std::time::Duration::from_secs(5),
        BufReader::new(reader.take(4 * 1024 * 1024 + 1)).read_line(&mut line),
    )
    .await
    .map_err(|_| "The request timed out.")?
    .map_err(|error| error.to_string())?;
    if line.len() > 4 * 1024 * 1024 {
        return Err("The request is too large.".into());
    }
    let request: ControlRequest = serde_json::from_str(&line).map_err(|error| error.to_string())?;
    if request.version != 1 {
        return write_control(
            &mut writer,
            ControlResponse {
                version: 1,
                id: request.id,
                result: None,
                error: Some("Unsupported protocol version. Use version 1.".into()),
            },
        )
        .await;
    }
    if request.id.len() > 80 {
        return Err("Invalid request identity.".into());
    }
    if let Err(error) = inknb_core::protocol::validate_tool(&request.method, &request.params) {
        return write_control(
            &mut writer,
            ControlResponse {
                version: 1,
                id: request.id,
                result: None,
                error: Some(error),
            },
        )
        .await;
    }
    if request.method == "events_subscribe" {
        return serve_event_subscription(app, request, &mut writer).await;
    }
    let identity = request.id.clone();
    let result = handle_request(app, request).await;
    let response = match result {
        Ok(result) => ControlResponse {
            version: 1,
            id: identity,
            result: Some(result),
            error: None,
        },
        Err(error) => ControlResponse {
            version: 1,
            id: identity,
            result: None,
            error: Some(error),
        },
    };
    write_control(&mut writer, response).await
}

async fn serve_event_subscription(
    app: tauri::AppHandle,
    request: ControlRequest,
    writer: &mut tokio::net::unix::OwnedWriteHalf,
) -> Result<(), String> {
    let mut query = match serde_json::from_value::<EventQuery>(request.params.clone()) {
        Ok(query) => query,
        Err(error) => {
            return write_control(
                writer,
                ControlResponse {
                    version: 1,
                    id: request.id,
                    result: None,
                    error: Some(error.to_string()),
                },
            )
            .await
        }
    };
    let _consumer_guard = query
        .consumer
        .clone()
        .map(|name| ActiveConsumerGuard::register(app.clone(), name));
    loop {
        let state = app.state::<DesktopState>();
        let notified = state.event_notification.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        let result = state
            .events
            .lock()
            .map_err(|error| error.to_string())
            .and_then(|store| store.read(&query));
        let page = match result {
            Ok(page) => page,
            Err(error) => {
                return write_control(
                    writer,
                    ControlResponse {
                        version: 1,
                        id: request.id,
                        result: None,
                        error: Some(error),
                    },
                )
                .await
            }
        };
        let has_events = !page.events.is_empty();
        query.after = page.next_cursor;
        write_control(
            writer,
            ControlResponse {
                version: 1,
                id: request.id.clone(),
                result: Some(serde_json::to_value(page).map_err(|error| error.to_string())?),
                error: None,
            },
        )
        .await?;
        if !has_events {
            let _ = tokio::time::timeout(std::time::Duration::from_secs(15), notified).await;
        }
    }
}

async fn handle_request(app: tauri::AppHandle, request: ControlRequest) -> Result<Value, String> {
    let method = request.method.clone();
    match method.as_str() {
        "decision_read" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct DecisionQuery {
                decision_id: uuid::Uuid,
                document_id: Option<uuid::Uuid>,
            }
            let query: DecisionQuery =
                serde_json::from_value(request.params).map_err(|error| error.to_string())?;
            app.state::<DesktopState>()
                .events
                .lock()
                .map_err(|error| error.to_string())?
                .read_decision(query.decision_id, query.document_id)
        }
        "tools_list" => {
            if request.params != json!({}) {
                return Err("This tool takes no parameters.".into());
            }
            Ok(json!({"tools": inknb_core::protocol::tools()}))
        }
        "protocol_info" => {
            if request.params != json!({}) {
                return Err("This tool takes no parameters.".into());
            }
            let consumers = read_consumer_statuses(&app.state::<DesktopState>())?;
            Ok(json!({
                "version": 1,
                "transport": "unix-json-lines",
                "socketPath": socket_path()?,
                "eventDelivery": "at-least-once",
                "streamMethod": "events_subscribe",
                "consumers": consumers,
                "componentGuide": include_str!("../../docs/components.md"),
                "previewGuide": include_str!("../../docs/previews.md"),
                "tools": inknb_core::protocol::tools()
            }))
        }
        "configuration_read" => {
            if request.params != json!({}) {
                return Err("This tool takes no parameters.".into());
            }
            let snapshot = configuration_read(app.clone())?;
            let shortcuts = inknb_core::shortcuts::resolve(&snapshot.effective.shortcuts)?;
            let mut result = serde_json::to_value(snapshot).map_err(|error| error.to_string())?;
            result["schema"] = serde_json::to_value(schemars::schema_for!(Configuration))
                .map_err(|error| error.to_string())?;
            result["shortcuts"] =
                serde_json::to_value(shortcuts).map_err(|error| error.to_string())?;
            Ok(result)
        }
        "configuration_write" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct ConfigurationWrite {
                source: String,
                expected_fingerprint: String,
            }
            let parameters: ConfigurationWrite =
                serde_json::from_value(request.params).map_err(|error| error.to_string())?;
            let state = app.state::<DesktopState>();
            let mut configuration = state
                .configuration
                .lock()
                .map_err(|error| error.to_string())?;
            let result = configuration.write(&parameters.source, &parameters.expected_fingerprint);
            let snapshot = configuration.snapshot();
            drop(configuration);
            keyboard::apply(&app, &snapshot.effective)?;
            app.emit_to("host", "inknb-configuration", &snapshot)
                .map_err(|error| error.to_string())?;
            result.and_then(|snapshot| {
                serde_json::to_value(snapshot).map_err(|error| error.to_string())
            })
        }
        "component_register" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Registration {
                path: String,
            }
            let registration: Registration =
                serde_json::from_value(request.params).map_err(|error| error.to_string())?;
            tauri::async_runtime::spawn_blocking(move || {
                let directory = application_directory()?;
                inknb_core::components::register(&directory, Path::new(&registration.path))
                    .and_then(|bundle| {
                        serde_json::to_value(bundle).map_err(|error| error.to_string())
                    })
            })
            .await
            .map_err(|error| error.to_string())?
        }
        "request_delivery" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct DeliveryQuery {
                request_id: uuid::Uuid,
            }
            let parsed: DeliveryQuery =
                serde_json::from_value(request.params).map_err(|error| error.to_string())?;
            let receipt = app
                .state::<DesktopState>()
                .events
                .lock()
                .map_err(|error| error.to_string())?
                .delivery(&parsed.request_id.to_string())?;
            Ok(json!({"requestId": parsed.request_id, "receipt": receipt}))
        }
        "activity_read" => {
            let query: inknb_core::activity::ActivityQuery =
                serde_json::from_value(request.params.clone()).map_err(|error| error.to_string())?;
            let page = app
                .state::<DesktopState>()
                .events
                .lock()
                .map_err(|error| error.to_string())?
                .read_activity(&query)?;
            serde_json::to_value(page).map_err(|error| error.to_string())
        }
        "events_read" => {
            let query: EventQuery =
                serde_json::from_value(request.params).map_err(|error| error.to_string())?;
            app.state::<DesktopState>()
                .events
                .lock()
                .map_err(|error| error.to_string())?
                .read(&query)
                .and_then(|page| serde_json::to_value(page).map_err(|error| error.to_string()))
        }
        "events_ack" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Acknowledgement {
                consumer: String,
                cursor: u64,
            }
            let acknowledgement: Acknowledgement =
                serde_json::from_value(request.params).map_err(|error| error.to_string())?;
            app.state::<DesktopState>()
                .events
                .lock()
                .map_err(|error| error.to_string())?
                .acknowledge(&acknowledgement.consumer, acknowledgement.cursor)?;
            Ok(json!({"acknowledged": acknowledgement.cursor}))
        }
        "events_consumer_status" => {
            let update: ConsumerStatusUpdate =
                serde_json::from_value(request.params).map_err(|error| error.to_string())?;
            let state = app.state::<DesktopState>();
            let connected = state
                .active_consumers
                .lock()
                .map_err(|error| error.to_string())?
                .contains_key(&update.consumer);
            let status = state
                .events
                .lock()
                .map_err(|error| error.to_string())?
                .update_consumer_status(&update, connected)?;
            state.event_notification.notify_waiters();
            let _ = app.emit("inknb-consumers", ());
            serde_json::to_value(status).map_err(|error| error.to_string())
        }
        "events_consumer_dead_letter" => {
            let input: DeadLetterInput =
                serde_json::from_value(request.params).map_err(|error| error.to_string())?;
            let state = app.state::<DesktopState>();
            let id = state
                .events
                .lock()
                .map_err(|error| error.to_string())?
                .record_dead_letter(&input)?;
            state.event_notification.notify_waiters();
            let _ = app.emit("inknb-consumers", ());
            Ok(json!({"deadLetterId": id}))
        }
        "events_consumers" => {
            let consumers = read_consumer_statuses(&app.state::<DesktopState>())?;
            Ok(json!({"consumers": consumers}))
        }
        "host_status" => {
            let status = app
                .state::<DesktopState>()
                .host_lifecycle
                .lock()
                .map_err(|error| error.to_string())?
                .clone();
            Ok(json!({
                "status": status,
                "windows": app.webview_windows().values().map(|window| {
                    json!({ "label": window.label(), "visible": window.is_visible().unwrap_or(false) })
                }).collect::<Vec<_>>()
            }))
        }
        "window_close" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct CloseWindow {
                window_id: uuid::Uuid,
            }
            let target: CloseWindow = serde_json::from_value(request.params.clone())
                .map_err(|error| error.to_string())?;
            let window = space_windows::window_for_identity(&app, Some(target.window_id))?;
            window.close().map_err(|error| error.to_string())?;
            Ok(json!({ "closing": true, "windowId": target.window_id }))
        }
        "window_show" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct WindowTarget {
                window_id: Option<uuid::Uuid>,
            }
            let target: WindowTarget = serde_json::from_value(request.params.clone())
                .map_err(|error| error.to_string())?;
            space_windows::window_for_identity(&app, target.window_id).and_then(|window| {
                window.unminimize().map_err(|error| error.to_string())?;
                window.show().map_err(|error| error.to_string())?;
                window.set_focus().map_err(|error| error.to_string())?;
                window
                    .with_webview(|_| {
                        let main_thread = objc2::MainThreadMarker::new().unwrap();
                        let application =
                            objc2_app_kit::NSApplication::sharedApplication(main_thread);
                        #[allow(deprecated)]
                        application.activateIgnoringOtherApps(true);
                    })
                    .map_err(|error| error.to_string())?;
                Ok(json!({"shown": true}))
            })
        }
        "screenshot" => {
            #[derive(Default, Deserialize)]
            #[serde(rename_all = "lowercase")]
            enum ScreenshotWindow {
                #[default]
                Main,
                Preview,
            }
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct ScreenshotParameters {
                #[serde(default)]
                window: ScreenshotWindow,
                window_id: Option<uuid::Uuid>,
            }
            let parameters: ScreenshotParameters = serde_json::from_value(request.params.clone())
                .map_err(|error| error.to_string())?;
            let label = match parameters.window {
                ScreenshotWindow::Main => {
                    space_windows::window_for_identity(&app, parameters.window_id)?
                        .label()
                        .to_string()
                }
                ScreenshotWindow::Preview => "preview".into(),
            };
            let mut state_request = request.clone();
            state_request.method = "ui_state".into();
            state_request.params = match label.strip_prefix("writing-") {
                Some(identity) => json!({ "windowId": identity }),
                None => json!({}),
            };
            let mut before = dispatch(&app, state_request.clone()).await?;
            let bytes = capture_window(&app, &label, None).await?;
            let mut after = dispatch(&app, state_request).await?;
            before
                .as_object_mut()
                .map(|state| state.remove("capturedAt"));
            let captured_at = after
                .as_object_mut()
                .and_then(|state| state.remove("capturedAt"));
            if before != after {
                Err("The editor changed during capture. Take another screenshot.".into())
            } else {
                after["capturedAt"] = captured_at.unwrap_or(Value::Null);
                after["captureId"] = Value::String(uuid::Uuid::new_v4().to_string());
                Ok(json!({
                    "window": label,
                    "state": after,
                    "data": base64::engine::general_purpose::STANDARD.encode(bytes)
                }))
            }
        }
        _ => {
            let requested_document = request
                .params
                .get("documentId")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let mut value = dispatch(&app, request).await?;
            if method == "requests_list" {
                if let Ok(consumers) = read_consumer_statuses(&app.state::<DesktopState>()) {
                    if let Some(items) = value.as_array_mut() {
                        for item in items {
                            let document_id = item
                                .get("documentId")
                                .and_then(Value::as_str)
                                .or(requested_document.as_deref());
                            if document_id.is_none() && item.get("hookConsumers").is_some() {
                                continue;
                            }
                            let matched = matching_hook_consumers(
                                &consumers,
                                document_id,
                                Some("request.created"),
                            );
                            if let Some(object) = item.as_object_mut() {
                                object.insert(
                                    "hookConsumers".into(),
                                    serde_json::to_value(&matched)
                                        .unwrap_or(Value::Array(vec![])),
                                );
                            }
                        }
                    }
                }
            } else if method == "agents_read" {
                if let Ok(consumers) = read_consumer_statuses(&app.state::<DesktopState>()) {
                    let document_id = value
                        .get("documentId")
                        .and_then(Value::as_str)
                        .or(requested_document.as_deref());
                    if document_id.is_some() || value.get("hookConsumers").is_none() {
                        let matched = matching_hook_consumers(&consumers, document_id, None);
                        if let Some(object) = value.as_object_mut() {
                            object.insert(
                                "hookConsumers".into(),
                                serde_json::to_value(&matched).unwrap_or(Value::Array(vec![])),
                            );
                        }
                    }
                }
            }
            Ok(value)
        }
    }
}
