use std::{borrow::Cow, path::Path};

use crate::contracts::FileCategory;

pub(super) fn path_rule(
    name: &str,
    is_dir: bool,
    inherited: Option<FileCategory>,
    parent: &str,
    grandparent: &str,
) -> Option<FileCategory> {
    use FileCategory::*;
    if inherited == Some(System) {
        return inherited;
    }
    let name = ascii_lower(name);
    let local = if is_dir {
        match name.as_ref() {
            "windows" | "system32" | "winsxs" => Some(System),
            "program files"
            | "program files (x86)"
            | "windowsapps"
            | "steam"
            | "steamlibrary"
            | "steamapps"
            | "epic games"
            | "riot games"
            | "ubisoft"
            | "ea games"
            | "battle.net"
            | "xboxgames"
            | "gog galaxy"
            | "discord"
            | "spotify" => Some(Apps),
            "programs"
                if parent.eq_ignore_ascii_case("local")
                    && grandparent.eq_ignore_ascii_case("appdata") =>
            {
                Some(Apps)
            }
            "apps" if parent.eq_ignore_ascii_case("scoop") => Some(Apps),
            "projects" | "repos" | "src" | "node_modules" | ".git" | "target" | ".ollama"
            | ".venv" | "venv" | "__pycache__" | ".gradle" | ".next" | ".cargo" | ".rustup"
            | ".nuget" | ".conda" | "miniconda3" | "anaconda3" | "jetbrains"
            | "microsoft vs code" | "cursor" | "docker" | "wsl" => Some(Dev),
            "sdk" if parent.eq_ignore_ascii_case("android") => Some(Dev),
            "temp" | "tmp" | "cache" | "code cache" | "gpucache" | "shadercache" | "crashdumps"
            | "$recycle.bin" => Some(Cache),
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
    match (local, inherited) {
        (Some(System), _) => Some(System),
        (Some(Cache), _) | (_, Some(Cache)) => Some(Cache),
        (Some(Dev), _) | (_, Some(Dev)) => Some(Dev),
        _ => local.or(inherited),
    }
}

pub(super) fn root_rule(path: &str) -> Option<FileCategory> {
    let mut parent = "";
    let mut grandparent = "";
    let mut rule = None;
    for name in path_components(path) {
        rule = path_rule(name, true, rule, parent, grandparent);
        grandparent = parent;
        parent = name;
    }
    rule
}

pub(super) fn path_components(path: &str) -> impl DoubleEndedIterator<Item = &str> {
    path.split(['\\', '/']).filter(|name| !name.is_empty())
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
        "exe" | "dll" | "msi" | "appx" | "appxbundle" | "msix" | "msixbundle" | "pak" | "vpk"
        | "asar" | "appimage" | "lnk" | "ocx" | "sys" => Apps,
        "mp4" | "mkv" | "mov" | "webm" | "avi" | "mp3" | "m4a" | "ogg" | "aac" | "wav" | "flac"
        | "png" | "jpg" | "jpeg" | "gif" | "webp" | "heic" | "tif" | "tiff" | "psd" | "blend"
        | "fbx" | "stl" | "glb" | "gltf" => Media,
        "rs" | "ts" | "tsx" | "js" | "jsx" | "py" | "c" | "cpp" | "h" | "hpp" | "cs" | "go"
        | "java" | "kt" | "swift" | "toml" | "lock" | "json" | "yaml" | "yml" | "sql" | "wasm"
        | "rlib" | "pdb" | "obj" | "gguf" | "safetensors" | "pt" | "pth" | "onnx" | "ipynb" => Dev,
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
            ("code.obj", Dev),
            ("game.bin", Other),
            ("resources.PAK", Apps),
            ("driver.sys", Apps),
            ("debug.log", Cache),
            ("backup.tar.gz", Archives),
            ("notes.MD", Documents),
            ("unknown", Other),
        ] {
            assert_eq!(file_category(name), category);
        }
        assert_eq!(path_rule("pagefile.sys", false, None, "", ""), Some(System));
        for (path, category) in [
            (r"C:\Program Files\Steam\steamapps", Some(Apps)),
            (r"C:\Program Files (x86)\JetBrains", Some(Dev)),
            (r"C:\Program Files\Microsoft VS Code\resources", Some(Dev)),
            (r"C:\SteamLibrary\steamapps\ShaderCache", Some(Cache)),
            (r"C:\Users\Me\AppData\Local\Programs\Game", Some(Apps)),
            (
                r"C:\Users\Me\AppData\Local\Programs\Game\Code Cache",
                Some(Cache),
            ),
            (r"C:\Users\Me\Projects\repo", Some(Dev)),
            (r"C:\Users\Me\scoop\apps", Some(Apps)),
            (r"C:\Users\Me\AppData\Local\Android\Sdk", Some(Dev)),
            (r"C:\Users\Me\Programs", None),
            (r"C:\Windows\Temp", Some(System)),
        ] {
            assert_eq!(root_rule(path), category, "{path}");
        }
    }
}
