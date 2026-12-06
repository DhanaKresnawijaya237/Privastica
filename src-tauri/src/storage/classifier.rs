use std::{borrow::Cow, path::Path};

use crate::contracts::FileCategory;

pub(super) fn path_rule(
    name: &str,
    is_dir: bool,
    inherited: Option<&FileCategory>,
) -> Option<FileCategory> {
    use FileCategory::*;
    let name = ascii_lower(name);
    if matches!(inherited, Some(System)) {
        return Some(System);
    }
    let local = if is_dir {
        match name.as_ref() {
            "windows" | "system32" | "winsxs" => Some(System),
            "program files" | "program files (x86)" | "steamlibrary" => Some(Apps),
            "node_modules" | ".git" | "target" | ".ollama" | ".venv" | "__pycache__"
            | ".gradle" | ".next" => Some(Dev),
            "temp" | "cache" | "code cache" | "gpucache" | "shadercache" | "$recycle.bin" => {
                Some(Cache)
            }
            _ => None,
        }
    } else if matches!(
        name.as_ref(),
        "hiberfil.sys" | "pagefile.sys" | "swapfile.sys"
    ) {
        Some(System)
    } else {
        None
    };
    local.or(inherited.copied())
}

fn ascii_lower(value: &str) -> Cow<'_, str> {
    if value.bytes().any(|byte| byte.is_ascii_uppercase()) {
        Cow::Owned(value.to_ascii_lowercase())
    } else {
        Cow::Borrowed(value)
    }
}

pub(super) fn extension(name: &str) -> Option<&str> {
    Path::new(name)
        .extension()
        .and_then(|extension| extension.to_str())
        .filter(|extension| !extension.is_empty())
}

pub(super) fn file_category(name: &str) -> FileCategory {
    use FileCategory::*;
    let extension = ascii_lower(extension(name).unwrap_or_default());
    match extension.as_ref() {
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

pub(super) fn dev_cache(name: &str) -> bool {
    matches!(
        ascii_lower(name).as_ref(),
        "node_modules" | "target" | ".venv" | "__pycache__" | ".gradle" | ".next"
    )
}

pub(super) fn project_output(name: &str) -> bool {
    matches!(ascii_lower(name).as_ref(), "dist" | "obj" | "bin")
}

pub(super) fn project_marker(name: &str) -> bool {
    matches!(
        ascii_lower(name).as_ref(),
        ".git"
            | "package.json"
            | "cargo.toml"
            | "pyproject.toml"
            | "go.mod"
            | "pom.xml"
            | "build.gradle"
            | "build.gradle.kts"
            | "cmakelists.txt"
    ) || extension(name).is_some_and(|ext| {
        ["sln", "slnx", "csproj", "vbproj", "fsproj", "vcxproj"]
            .iter()
            .any(|project| ext.eq_ignore_ascii_case(project))
    })
}

pub(super) fn temp_cache(name: &str, is_dir: bool) -> bool {
    if is_dir {
        matches!(
            ascii_lower(name).as_ref(),
            "temp" | "cache" | "code cache" | "gpucache" | "shadercache"
        )
    } else {
        extension(name)
            .is_some_and(|ext| ext.eq_ignore_ascii_case("tmp") || ext.eq_ignore_ascii_case("log"))
            || matches!(ascii_lower(name).as_ref(), ".tmp" | ".log")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use FileCategory::*;

    #[test]
    fn classifies_by_extension_and_ancestry() {
        for (name, category) in [
            ("example.EXE", Apps),
            ("scene.blend", Media),
            ("weights.safetensors", Dev),
            ("debug.log", Cache),
            ("backup.tar.gz", Archives),
            ("notes.MD", Documents),
            ("unknown", Other),
        ] {
            assert_eq!(
                std::mem::discriminant(&file_category(name)),
                std::mem::discriminant(&category)
            );
        }
        assert!(matches!(path_rule("Program Files", true, None), Some(Apps)));
        assert!(matches!(path_rule("node_modules", true, None), Some(Dev)));
        assert!(matches!(
            path_rule("notes.md", false, Some(&Dev)),
            Some(Dev)
        ));
        assert!(matches!(path_rule("Temp", true, None), Some(Cache)));
        assert!(matches!(
            path_rule("pagefile.sys", false, None),
            Some(System)
        ));
        assert!(matches!(
            path_rule("Temp", true, Some(&System)),
            Some(System)
        ));
    }
}
