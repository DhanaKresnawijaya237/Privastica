use std::path::Path;

use crate::contracts::FileCategory;

pub(super) fn path_rule(
    name: &str,
    is_dir: bool,
    inherited: Option<&FileCategory>,
) -> Option<FileCategory> {
    use FileCategory::*;
    let name = name.to_ascii_lowercase();
    if matches!(inherited, Some(System)) {
        return Some(System);
    }
    let local = if is_dir {
        match name.as_str() {
            "windows" | "system32" | "winsxs" => Some(System),
            "program files" | "program files (x86)" | "steamlibrary" => Some(Apps),
            "node_modules" | ".git" | "target" | ".ollama" | ".venv" => Some(Dev),
            "temp" | "cache" | "code cache" | "$recycle.bin" => Some(Cache),
            _ => None,
        }
    } else if matches!(
        name.as_str(),
        "hiberfil.sys" | "pagefile.sys" | "swapfile.sys"
    ) {
        Some(System)
    } else {
        None
    };
    local.or_else(|| inherited.cloned())
}

pub(super) fn file_category(name: &str) -> FileCategory {
    use FileCategory::*;
    let extension = Path::new(name)
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    match extension.as_str() {
        "exe" | "dll" | "msi" | "appx" | "appxbundle" | "msix" | "msixbundle" => Apps,
        "mp4" | "mkv" | "mov" | "webm" | "avi" | "mp3" | "m4a" | "ogg" | "aac" | "wav" | "flac"
        | "png" | "jpg" | "jpeg" | "gif" | "webp" | "heic" | "tif" | "tiff" | "psd" | "blend"
        | "fbx" | "obj" | "stl" | "glb" | "gltf" => Media,
        "gguf" | "safetensors" | "pt" | "bin" | "rs" | "ts" | "tsx" | "js" | "jsx" | "py" | "c"
        | "cpp" | "h" | "hpp" | "cs" | "go" | "java" | "toml" | "lock" => Dev,
        "tmp" | "log" => Cache,
        "zip" | "7z" | "rar" | "tar" | "gz" | "xz" | "bz2" | "iso" => Archives,
        "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "md" | "txt" | "csv" | "rtf"
        | "odt" => Documents,
        _ => Other,
    }
}
