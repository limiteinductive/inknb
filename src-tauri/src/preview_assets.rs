use base64::Engine;
use inknb_core::storage::{application_directory, atomic_write};
use serde::{Deserialize, Serialize};
use std::fs;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

#[tauri::command]
pub async fn register_preview(path: String) -> Result<inknb_core::previews::PreviewInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        inknb_core::previews::register(&application_directory()?, Path::new(&path))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfFile {
    data: String,
    file_hash: String,
}

#[tauri::command]
pub async fn read_pdf(path: String) -> Result<PdfFile, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = inknb_core::previews::read_pdf(Path::new(&path))?;
        Ok(PdfFile {
            file_hash: inknb_core::storage::fingerprint(&bytes),
            data: base64::engine::general_purpose::STANDARD.encode(bytes),
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn register_pdf(
    document_id: uuid::Uuid,
    title: String,
    path: String,
    file_hash: String,
) -> Result<inknb_core::previews::PreviewInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        inknb_core::previews::register_pdf(
            &application_directory()?,
            document_id,
            &title,
            Path::new(&path),
            &file_hash,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn preview_info(artifact_id: String) -> Result<inknb_core::previews::PreviewInfo, String> {
    inknb_core::previews::info(&application_directory()?, &artifact_id)
}

#[tauri::command]
pub fn preview_file(artifact_id: String, name: String) -> Result<String, String> {
    Ok(
        base64::engine::general_purpose::STANDARD.encode(inknb_core::previews::asset(
            &application_directory()?,
            &artifact_id,
            &name,
        )?),
    )
}

#[tauri::command]
pub async fn register_markdown_preview(
    document_id: uuid::Uuid,
    title: String,
    source_text: String,
    html: String,
    source_map: Vec<inknb_core::previews::SourceMapping>,
) -> Result<inknb_core::previews::PreviewInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let directory = application_directory()?;
        let package = directory.join(format!(".preview-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&package).map_err(|error| error.to_string())?;
        let result = (|| {
            atomic_write(&package.join("source.txt"), source_text.as_bytes())?;
            atomic_write(&package.join("index.html"), html.as_bytes())?;
            let mut title_end = title.len().min(160);
            while !title.is_char_boundary(title_end) {
                title_end -= 1;
            }
            let manifest = inknb_core::previews::PreviewManifest {
                page: None,
                version: 1,
                document_id,
                kind: inknb_core::previews::PreviewKind::Html,
                title: title[..title_end].to_owned(),
                entry: "index.html".into(),
                source: "source.txt".into(),
                source_map,
            };
            atomic_write(
                &package.join("inknb-preview.json"),
                &serde_json::to_vec(&manifest).map_err(|error| error.to_string())?,
            )?;
            inknb_core::previews::register(&directory, &package)
        })();
        let _ = fs::remove_dir_all(package);
        result
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn relative_asset_path(
    document_path: Option<String>,
    asset_path: String,
) -> Result<String, String> {
    let asset = Path::new(&asset_path)
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let Some(document) = document_path else {
        return Ok(asset.to_string_lossy().into_owned());
    };
    let parent = Path::new(&document)
        .parent()
        .ok_or("The document has no parent directory.")?;
    let base: Vec<_> = parent.components().collect();
    let target: Vec<_> = asset.components().collect();
    let shared = base
        .iter()
        .zip(&target)
        .take_while(|(first, second)| first == second)
        .count();
    let mut relative = PathBuf::new();
    for _component in &base[shared..] {
        relative.push("..");
    }
    for component in &target[shared..] {
        relative.push(component.as_os_str());
    }
    Ok(relative.to_string_lossy().into_owned())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewAssetRequest {
    document_path: Option<String>,
    reference: String,
    version: Option<String>,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum PreviewAsset {
    Unchanged,
    Available { version: String, source: String },
    Unavailable,
}

#[tauri::command]
pub async fn preview_assets(
    requests: Vec<PreviewAssetRequest>,
) -> Result<Vec<PreviewAsset>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        requests
            .into_iter()
            .map(|request| {
                if tauri::Url::parse(&request.reference).is_ok() {
                    return PreviewAsset::Unavailable;
                }
                let Ok(decoded) =
                    percent_encoding::percent_decode_str(&request.reference).decode_utf8()
                else {
                    return PreviewAsset::Unavailable;
                };
                let path = Path::new(decoded.as_ref());
                let path = if path.is_absolute() {
                    path.to_path_buf()
                } else if let Some(parent) = request
                    .document_path
                    .as_ref()
                    .and_then(|path| Path::new(path).parent())
                {
                    parent.join(path)
                } else {
                    return PreviewAsset::Unavailable;
                };
                let extension = path
                    .extension()
                    .and_then(|extension| extension.to_str())
                    .unwrap_or_default()
                    .to_lowercase();
                let content_type = match extension.as_str() {
                    "png" => "image/png",
                    "jpg" | "jpeg" => "image/jpeg",
                    "webp" => "image/webp",
                    "svg" => "image/svg+xml",
                    "gif" => "image/gif",
                    _ => return PreviewAsset::Unavailable,
                };
                let Ok(metadata) = fs::metadata(&path) else {
                    return PreviewAsset::Unavailable;
                };
                if !metadata.is_file() || metadata.len() > 12 * 1024 * 1024 {
                    return PreviewAsset::Unavailable;
                }
                let version = format!(
                    "{}:{}:{}:{}:{}:{}:{}",
                    metadata.dev(),
                    metadata.ino(),
                    metadata.len(),
                    metadata.mtime(),
                    metadata.mtime_nsec(),
                    metadata.ctime(),
                    metadata.ctime_nsec()
                );
                if request.version.as_ref() == Some(&version) {
                    return PreviewAsset::Unchanged;
                }
                let Ok(bytes) = fs::read(path) else {
                    return PreviewAsset::Unavailable;
                };
                PreviewAsset::Available {
                    version,
                    source: format!(
                        "data:{content_type};base64,{}",
                        base64::engine::general_purpose::STANDARD.encode(bytes)
                    ),
                }
            })
            .collect()
    })
    .await
    .map_err(|error| error.to_string())
}
