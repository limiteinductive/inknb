use inknb_core::storage::application_directory;
use std::path::Path;

pub fn register(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("component-navigation")
                .on_navigation(|_, url| {
                    matches!(
                        url.scheme(),
                        "tauri" | "inknb-component" | "inknb-preview" | "about"
                    ) || (cfg!(debug_assertions)
                        && url.scheme() == "http"
                        && url.host_str() == Some("127.0.0.1")
                        && url.port() == Some(1420))
                })
                .build(),
        )
        .register_asynchronous_uri_scheme_protocol("inknb-component", |_, request, responder| {
            tauri::async_runtime::spawn_blocking(move || {
                let result = (|| -> Result<(Vec<u8>, &str), String> {
                    if request.method() != "GET" {
                        return Err("Use GET for component assets.".into());
                    }
                    let path = percent_encoding::percent_decode_str(request.uri().path())
                        .decode_utf8()
                        .map_err(|error| error.to_string())?;
                    if path == "/runtime/v1.js" {
                        return Ok((
                            include_bytes!("../../component-runtime/runtime.js").to_vec(),
                            "text/javascript",
                        ));
                    }
                    let (identity, file) = path
                        .trim_start_matches('/')
                        .split_once('/')
                        .ok_or("Unknown component asset.")?;
                    if Path::new(file)
                        .components()
                        .any(|part| !matches!(part, std::path::Component::Normal(_)))
                    {
                        return Err("Invalid component asset path.".into());
                    }
                    let bundle = inknb_core::components::load(&application_directory()?, identity)?;
                    let bytes = bundle
                        .files
                        .get(file)
                        .ok_or("Unknown component asset.")?
                        .clone();
                    let mime = match Path::new(file)
                        .extension()
                        .and_then(|extension| extension.to_str())
                        .unwrap_or_default()
                    {
                        "html" => "text/html; charset=utf-8",
                        "js" | "mjs" => "text/javascript",
                        "css" => "text/css",
                        "svg" => "image/svg+xml",
                        "png" => "image/png",
                        "jpg" | "jpeg" => "image/jpeg",
                        "webp" => "image/webp",
                        "woff2" => "font/woff2",
                        "json" => "application/json",
                        _ => "application/octet-stream",
                    };
                    if file == bundle.manifest.entry {
                        let mut html = br#"<!doctype html><script src="inknb-component://localhost/runtime/v1.js"></script>"#.to_vec();
                        html.extend(bytes);
                        return Ok((html, mime));
                    }
                    Ok((bytes, mime))
                })();
                let (status, bytes, mime) = match result {
                    Ok((bytes, mime)) => (200, bytes, mime),
                    Err(_) => (404, b"Component unavailable".to_vec(), "text/plain"),
                };
                let response = tauri::http::Response::builder()
                    .status(status)
                    .header("Content-Type", mime)
                    .header("Access-Control-Allow-Origin", "*")
                    .header("X-Content-Type-Options", "nosniff")
                    .header("Content-Security-Policy", "default-src 'none'; script-src inknb-component: 'unsafe-inline'; style-src inknb-component: 'unsafe-inline'; img-src inknb-component: data: blob:; font-src inknb-component: data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts")
                    .body(bytes)
                    .unwrap();
                responder.respond(response);
            });
        })
        .register_asynchronous_uri_scheme_protocol("inknb-preview", |_, request, responder| {
            tauri::async_runtime::spawn_blocking(move || {
                let runtime = include_bytes!("../../preview-runtime/runtime.js");
                let runtime_path =
                    format!("/runtime/{}.js", inknb_core::storage::fingerprint(runtime));
                let result = (|| -> Result<(Vec<u8>, &str), String> {
                    if request.method() != "GET" {
                        return Err("Use GET for preview assets.".into());
                    }
                    let path = percent_encoding::percent_decode_str(request.uri().path())
                        .decode_utf8()
                        .map_err(|error| error.to_string())?;
                    if path == runtime_path {
                        return Ok((runtime.to_vec(), "text/javascript"));
                    }
                    let (identity, name) = path
                        .trim_start_matches('/')
                        .split_once('/')
                        .ok_or("Unknown preview asset.")?;
                    let directory = application_directory()?;
                    let record = inknb_core::previews::load(&directory, identity)?;
                    let mut bytes = inknb_core::previews::asset(&directory, identity, name)?;
                    let mime = match Path::new(name)
                        .extension()
                        .and_then(|extension| extension.to_str())
                        .unwrap_or_default()
                    {
                        "html" => "text/html; charset=utf-8",
                        "css" => "text/css",
                        "js" | "mjs" => "text/javascript",
                        "svg" => "image/svg+xml",
                        "png" => "image/png",
                        "jpg" | "jpeg" => "image/jpeg",
                        "webp" => "image/webp",
                        "gif" => "image/gif",
                        "woff" => "font/woff",
                        "woff2" => "font/woff2",
                        "ttf" => "font/ttf",
                        "otf" => "font/otf",
                        "pdf" => "application/pdf",
                        "json" => "application/json",
                        _ => "text/plain; charset=utf-8",
                    };
                    if name == record.manifest.entry
                        && matches!(record.manifest.kind, inknb_core::previews::PreviewKind::Html)
                    {
                        let mut rendered = format!(
                            r#"<!doctype html><script src="inknb-preview://localhost{runtime_path}"></script>"#
                        )
                        .into_bytes();
                        rendered.append(&mut bytes);
                        bytes = rendered;
                    }
                    Ok((bytes, mime))
                })();
                let (status, bytes, mime) = match result {
                    Ok((bytes, mime)) => (200, bytes, mime),
                    Err(_) => (404, b"Preview unavailable".to_vec(), "text/plain"),
                };
                let response = tauri::http::Response::builder()
                    .status(status)
                    .header("Content-Type", mime)
                    .header("Access-Control-Allow-Origin", "*")
                    .header("X-Content-Type-Options", "nosniff")
                    .header("Content-Security-Policy", "default-src 'none'; script-src inknb-preview: 'unsafe-inline'; style-src inknb-preview: 'unsafe-inline'; img-src inknb-preview: data: blob:; font-src inknb-preview: data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts")
                    .body(bytes)
                    .unwrap();
                responder.respond(response);
            });
        })
}
