use crate::storage::{atomic_write, fingerprint};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use uuid::Uuid;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SourceRange {
    pub from: usize,
    pub to: usize,
    pub expected_text: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Rectangle {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum RenderTarget {
    Element {
        #[serde(rename = "elementId")]
        element_id: String,
    },
    Page {
        page: u32,
        rectangle: Rectangle,
    },
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SourceMapping {
    pub id: String,
    pub source: SourceRange,
    pub target: RenderTarget,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PreviewKind {
    Html,
    Pdf,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PageRole {
    Text,
    Item,
    Container,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PageBinding {
    pub identity: Uuid,
    pub element_id: String,
    pub role: PageRole,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DocumentPage {
    pub bindings: Vec<PageBinding>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreviewManifest {
    pub version: u32,
    pub document_id: Uuid,
    pub kind: PreviewKind,
    pub title: String,
    pub entry: String,
    pub source: String,
    #[serde(default)]
    pub source_map: Vec<SourceMapping>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<DocumentPage>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreviewRecord {
    pub manifest: PreviewManifest,
    pub source_hash: String,
    pub files: BTreeMap<String, String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewInfo {
    pub artifact_id: String,
    pub manifest: PreviewManifest,
    pub source_hash: String,
    pub source_text: String,
    pub path: PathBuf,
    pub file_hash: String,
}

pub fn register(directory: &Path, package: &Path) -> Result<PreviewInfo, String> {
    if !package.is_absolute() {
        return Err("Use an absolute preview package directory.".into());
    }
    let root = package.canonicalize().map_err(|error| error.to_string())?;
    let mut directories = vec![root.clone()];
    let mut files = BTreeMap::new();
    let mut total = 0;
    while let Some(directory) = directories.pop() {
        for entry in fs::read_dir(directory).map_err(|error| error.to_string())? {
            let path = entry.map_err(|error| error.to_string())?.path();
            let metadata = fs::symlink_metadata(&path).map_err(|error| error.to_string())?;
            if metadata.is_dir() {
                directories.push(path);
                continue;
            }
            if !metadata.is_file() || metadata.file_type().is_symlink() {
                return Err("Preview packages contain regular files and directories only.".into());
            }
            if metadata.len() > 64 * 1024 * 1024 || files.len() >= 512 {
                return Err("Use at most 512 preview files, each at most 64 MiB.".into());
            }
            let mut bytes = Vec::new();
            fs::File::open(&path)
                .map_err(|error| error.to_string())?
                .take(64 * 1024 * 1024 + 1)
                .read_to_end(&mut bytes)
                .map_err(|error| error.to_string())?;
            if bytes.len() > 64 * 1024 * 1024 {
                return Err("A preview file exceeds 64 MiB.".into());
            }
            total += bytes.len();
            if total > 128 * 1024 * 1024 {
                return Err("A preview package must stay within 128 MiB.".into());
            }
            let name = path
                .strip_prefix(&root)
                .map_err(|error| error.to_string())?
                .to_str()
                .ok_or("Use UTF-8 preview file names.")?
                .to_owned();
            files.insert(name, bytes);
        }
    }
    register_files(directory, files)
}

fn register_files(
    directory: &Path,
    files: BTreeMap<String, Vec<u8>>,
) -> Result<PreviewInfo, String> {
    let manifest: PreviewManifest = serde_json::from_slice(
        files
            .get("inknb-preview.json")
            .ok_or("The package needs inknb-preview.json.")?,
    )
    .map_err(|error| error.to_string())?;
    if manifest.version != 1
        || manifest.title.is_empty()
        || manifest.title.len() > 160
        || manifest.source_map.len() > 10000
    {
        return Err("Use preview format 1, a title, and at most 10000 source mappings.".into());
    }
    let entry = files
        .get(&manifest.entry)
        .ok_or("The preview entry is missing.")?;
    if let Some(page) = &manifest.page {
        if !matches!(manifest.kind, PreviewKind::Html)
            || page.bindings.is_empty()
            || page.bindings.len() > 10000
        {
            return Err("A document page needs HTML and between 1 and 10000 node bindings.".into());
        }
        let identities: std::collections::HashSet<_> = page
            .bindings
            .iter()
            .map(|binding| binding.identity)
            .collect();
        let elements: std::collections::HashSet<_> = page
            .bindings
            .iter()
            .map(|binding| &binding.element_id)
            .collect();
        if identities.len() != page.bindings.len()
            || elements.len() != page.bindings.len()
            || page
                .bindings
                .iter()
                .any(|binding| binding.element_id.is_empty() || binding.element_id.len() > 200)
        {
            return Err(
                "Document page bindings need unique node identities and element identifiers."
                    .into(),
            );
        }
    }
    match manifest.kind {
        PreviewKind::Html => {
            if !manifest.entry.ends_with(".html") {
                return Err("An HTML preview needs an .html entry.".into());
            }
            std::str::from_utf8(entry).map_err(|_| "The HTML entry must use UTF-8.")?;
        }
        PreviewKind::Pdf => {
            if !complete_pdf(entry) {
                return Err("The PDF entry is incomplete or invalid.".into());
            }
        }
    }
    let source = files
        .get(&manifest.source)
        .ok_or("The source snapshot is missing.")?;
    if source.len() > 4 * 1024 * 1024 {
        return Err("The source snapshot must stay within 4 MiB.".into());
    }
    let source_text =
        std::str::from_utf8(source).map_err(|_| "The source snapshot must use UTF-8.")?;
    let units: Vec<u16> = source_text.encode_utf16().collect();
    let mut mapping_ids = std::collections::HashSet::new();
    for mapping in &manifest.source_map {
        if mapping.id.is_empty() || !mapping_ids.insert(&mapping.id) {
            return Err("Source mapping identities must be nonempty and unique.".into());
        }
        let range = &mapping.source;
        if range.from > range.to
            || range.to > units.len()
            || String::from_utf16(&units[range.from..range.to])
                .ok()
                .as_deref()
                != Some(&range.expected_text)
        {
            return Err(format!(
                "Source mapping {} does not match the UTF-16 source range.",
                mapping.id
            ));
        }
        match (&manifest.kind, &mapping.target) {
            (PreviewKind::Html, RenderTarget::Element { element_id }) if !element_id.is_empty() => {
            }
            (PreviewKind::Pdf, RenderTarget::Page { page, rectangle })
                if *page > 0
                    && [
                        rectangle.left,
                        rectangle.top,
                        rectangle.width,
                        rectangle.height,
                    ]
                    .iter()
                    .all(|value| value.is_finite() && (0.0..=1.0).contains(value))
                    && rectangle.width > 0.0
                    && rectangle.height > 0.0
                    && rectangle.left + rectangle.width <= 1.000001
                    && rectangle.top + rectangle.height <= 1.000001 => {}
            _ => {
                return Err(format!(
                    "Source mapping {} has an invalid rendered target.",
                    mapping.id
                ));
            }
        }
    }
    let record = PreviewRecord {
        source_hash: fingerprint(source),
        manifest,
        files: files
            .iter()
            .map(|(name, bytes)| (name.clone(), fingerprint(bytes)))
            .collect(),
    };
    let bytes = serde_json::to_vec(&record).map_err(|error| error.to_string())?;
    let artifact_id = fingerprint(&bytes);
    let storage = directory.join("previews");
    fs::create_dir_all(&storage).map_err(|error| error.to_string())?;
    let target = storage.join(&artifact_id);
    if !target.exists() {
        let temporary = storage.join(format!(".{}", Uuid::new_v4()));
        let result = (|| -> Result<(), String> {
            fs::create_dir(&temporary).map_err(|error| error.to_string())?;
            for (name, bytes) in &files {
                let destination = temporary.join("files").join(name);
                fs::create_dir_all(destination.parent().unwrap())
                    .map_err(|error| error.to_string())?;
                atomic_write(&destination, bytes)?;
            }
            atomic_write(&temporary.join("record.json"), &bytes)?;
            fs::rename(&temporary, &target).map_err(|error| error.to_string())?;
            fs::File::open(&storage)
                .and_then(|directory| directory.sync_all())
                .map_err(|error| error.to_string())?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_dir_all(&temporary);
        }
        result?;
    }
    info(directory, &artifact_id)
}

fn complete_pdf(bytes: &[u8]) -> bool {
    bytes.starts_with(b"%PDF-")
        && bytes[bytes.len().saturating_sub(1024)..]
            .windows(5)
            .any(|window| window == b"%%EOF")
}

const PDF_ENTRY: &str = "document.pdf";
const PDF_LIMIT: u64 = 64 * 1024 * 1024;

pub fn read_pdf(path: &Path) -> Result<Vec<u8>, String> {
    if !path.is_absolute() {
        return Err("Use the absolute path of a local PDF.".into());
    }
    if !path
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("pdf"))
    {
        return Err("Choose a file whose name ends in .pdf.".into());
    }
    let unavailable = |error: std::io::Error| match error.kind() {
        std::io::ErrorKind::NotFound => format!("There is no file at {}.", path.display()),
        _ => format!("This PDF could not be read: {error}"),
    };
    if !fs::metadata(path).map_err(unavailable)?.is_file() {
        return Err("Choose a PDF file, not a folder.".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(unavailable)?
        .take(PDF_LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(unavailable)?;
    if bytes.len() as u64 > PDF_LIMIT {
        return Err("This PDF is larger than 64 MiB.".into());
    }
    if !complete_pdf(&bytes) {
        return Err(
            "This file is not a complete PDF. Download it again or export a new copy.".into(),
        );
    }
    Ok(bytes)
}

pub fn register_pdf(
    directory: &Path,
    document_id: Uuid,
    title: &str,
    path: &Path,
    file_hash: &str,
) -> Result<PreviewInfo, String> {
    let bytes = read_pdf(path)?;
    if fingerprint(&bytes) != file_hash {
        return Err("The PDF changed during the import. Import it again.".into());
    }
    let mut title_end = title.len().min(160);
    while !title.is_char_boundary(title_end) {
        title_end -= 1;
    }
    let manifest = PreviewManifest {
        version: 1,
        document_id,
        kind: PreviewKind::Pdf,
        title: title[..title_end].to_owned(),
        entry: PDF_ENTRY.into(),
        source: "source.txt".into(),
        source_map: Vec::new(),
        page: None,
    };
    register_files(
        directory,
        BTreeMap::from([
            (
                "inknb-preview.json".to_owned(),
                serde_json::to_vec(&manifest).map_err(|error| error.to_string())?,
            ),
            (PDF_ENTRY.to_owned(), bytes),
            ("source.txt".to_owned(), Vec::new()),
        ]),
    )
}

pub fn load(directory: &Path, artifact_id: &str) -> Result<PreviewRecord, String> {
    if artifact_id.len() != 64 || !artifact_id.bytes().all(|value| value.is_ascii_hexdigit()) {
        return Err("Use a registered preview artifact identity.".into());
    }
    let bytes = fs::read(
        directory
            .join("previews")
            .join(artifact_id)
            .join("record.json"),
    )
    .map_err(|_| "This preview is unavailable. Ask your agent to publish it again.")?;
    if fingerprint(&bytes) != artifact_id {
        return Err("The registered preview changed.".into());
    }
    serde_json::from_slice(&bytes).map_err(|error| error.to_string())
}

pub fn asset(directory: &Path, artifact_id: &str, name: &str) -> Result<Vec<u8>, String> {
    if Path::new(name)
        .components()
        .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err("Invalid preview asset path.".into());
    }
    let record = load(directory, artifact_id)?;
    let expected = record.files.get(name).ok_or("Unknown preview asset.")?;
    let bytes = fs::read(
        directory
            .join("previews")
            .join(artifact_id)
            .join("files")
            .join(name),
    )
    .map_err(|error| error.to_string())?;
    if &fingerprint(&bytes) != expected {
        return Err("The registered preview asset changed.".into());
    }
    Ok(bytes)
}

pub fn info(directory: &Path, artifact_id: &str) -> Result<PreviewInfo, String> {
    let record = load(directory, artifact_id)?;
    let source = asset(directory, artifact_id, &record.manifest.source)?;
    let file_hash = record
        .files
        .get(&record.manifest.entry)
        .ok_or("The preview entry is missing.")?
        .clone();
    Ok(PreviewInfo {
        path: directory
            .join("previews")
            .join(artifact_id)
            .join("files")
            .join(&record.manifest.entry),
        file_hash,
        artifact_id: artifact_id.into(),
        manifest: record.manifest,
        source_hash: record.source_hash,
        source_text: String::from_utf8(source).map_err(|error| error.to_string())?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const PDF: &[u8] = b"%PDF-1.4\nsynthetic\n%%EOF\n";

    fn workspace() -> PathBuf {
        let directory = std::env::temp_dir().join(format!("inknb-pdf-{}", Uuid::new_v4()));
        fs::create_dir_all(&directory).unwrap();
        directory
    }

    #[test]
    fn keeps_a_pdf_after_the_original_is_gone() {
        let directory = workspace();
        let original = directory.join("Garden Study.PDF");
        fs::write(&original, PDF).unwrap();
        let title = format!("{}é", "a".repeat(159));
        let imported = register_pdf(
            &directory,
            Uuid::new_v4(),
            &title,
            &original,
            &fingerprint(PDF),
        )
        .unwrap();
        fs::remove_file(&original).unwrap();

        assert_eq!(fs::read(&imported.path).unwrap(), PDF);
        assert_eq!(imported.file_hash, fingerprint(PDF));
        assert_eq!(
            asset(&directory, &imported.artifact_id, PDF_ENTRY).unwrap(),
            PDF
        );
        let information = info(&directory, &imported.artifact_id).unwrap();
        assert_eq!(information.manifest.title, "a".repeat(159));
        assert_eq!(information.source_text, "");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn refuses_files_that_are_not_complete_pdfs() {
        let directory = workspace();
        let refused = |name: &str, bytes: &[u8]| {
            let path = directory.join(name);
            fs::write(&path, bytes).unwrap();
            read_pdf(&path).unwrap_err()
        };
        assert!(refused("notes.txt", PDF).contains("ends in .pdf"));
        assert!(refused("page.pdf", b"<html></html>").contains("not a complete PDF"));
        assert!(refused("cut.pdf", b"%PDF-1.4\ncut").contains("not a complete PDF"));
        assert!(
            read_pdf(&directory.join("missing.pdf"))
                .unwrap_err()
                .contains("There is no file at")
        );
        assert!(
            read_pdf(Path::new("document.pdf"))
                .unwrap_err()
                .contains("absolute path")
        );

        let changed = directory.join("changed.pdf");
        fs::write(&changed, PDF).unwrap();
        assert!(
            register_pdf(
                &directory,
                Uuid::new_v4(),
                "Changed",
                &changed,
                &fingerprint(b"earlier")
            )
            .err()
            .unwrap()
            .contains("changed during the import")
        );
        assert!(!directory.join("previews").exists());
        fs::remove_dir_all(directory).unwrap();
    }
}
