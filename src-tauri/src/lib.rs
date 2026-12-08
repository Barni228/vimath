// The desktop app: the web app in a window of its own, where a note can be a
// Markdown file. The app opens .md files from Finder or Explorer, and the
// page opens, reads and saves files with the commands here. They read and
// write Markdown and text files only.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

/// The kinds of file a note can be.
const EXTENSIONS: [&str; 3] = ["md", "markdown", "txt"];

/// Files the system asked the app to open, until the page takes them.
#[derive(Default)]
struct OpenedFiles(Mutex<Vec<String>>);

/// `path`, if it names a Markdown or text file.
fn text_file(path: &str) -> Result<&Path, String> {
    let path = Path::new(path);
    let extension = path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase);
    match extension {
        Some(e) if EXTENSIONS.contains(&e.as_str()) => Ok(path),
        _ => Err(format!("vimath opens only Markdown and text files, not {}", path.display())),
    }
}

/// The file's full path, the same however it was reached, so that the page
/// can tell when a file is open already. None if there is no such file.
fn full_path(path: &Path) -> Option<String> {
    let path = dunce::canonicalize(path).ok().filter(|p| p.is_file())?;
    Some(path.to_string_lossy().into_owned())
}

/// Passes files to open to the page, which takes them with
/// `take_opened_files`, then brings the window forward.
fn open_files(app: &AppHandle, paths: impl IntoIterator<Item = PathBuf>) {
    let paths: Vec<String> = paths.into_iter().filter_map(|p| full_path(&p)).collect();
    if !paths.is_empty() {
        app.state::<OpenedFiles>().0.lock().unwrap().extend(paths);
        let _ = app.emit("files-opened", ());
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[tauri::command]
fn take_opened_files(opened: State<OpenedFiles>) -> Vec<String> {
    std::mem::take(&mut *opened.0.lock().unwrap())
}

/// Asks which files to open.
#[tauri::command]
async fn open_files_dialog(app: AppHandle) -> Vec<String> {
    let picked = app
        .dialog()
        .file()
        .add_filter("Markdown", &EXTENSIONS)
        .blocking_pick_files()
        .unwrap_or_default();
    picked.into_iter().filter_map(|p| full_path(&p.into_path().ok()?)).collect()
}

#[tauri::command]
async fn read_text_file(path: String) -> Result<String, String> {
    let path = text_file(&path)?;
    std::fs::read_to_string(path).map_err(|e| format!("Couldn't open {}: {e}", path.display()))
}

#[tauri::command]
async fn write_text_file(path: String, content: String) -> Result<(), String> {
    let path = text_file(&path)?;
    std::fs::write(path, content).map_err(|e| format!("Couldn't save {}: {e}", path.display()))
}

/// Asks where to save, then saves there. Returns the file's path, or None if
/// the save dialog was cancelled.
#[tauri::command]
async fn save_file_as(app: AppHandle, file_name: String, content: String) -> Result<Option<String>, String> {
    let Some(path) = app
        .dialog()
        .file()
        .set_file_name(&file_name)
        .add_filter("Markdown", &["md"])
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let path = path.into_path().map_err(|e| e.to_string())?;
    let path = path.to_string_lossy();
    write_text_file(path.to_string(), content).await?;
    Ok(full_path(Path::new(&*path)))
}

/// Tauri's menu, with a File menu like a text editor's. Its items' shortcuts
/// reach the page first, which handles them too.
#[cfg(target_os = "macos")]
fn menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};

    let menu = Menu::default(app)?;
    if let Some(file) = menu.items()?.get(1).and_then(|item| item.as_submenu()) {
        file.prepend_items(&[
            &MenuItem::with_id(app, "new", "New Note", true, Some("CmdOrCtrl+N"))?,
            &MenuItem::with_id(app, "open", "Open…", true, Some("CmdOrCtrl+O"))?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "save", "Save", true, Some("CmdOrCtrl+S"))?,
            &MenuItem::with_id(app, "save-as", "Save As…", true, Some("CmdOrCtrl+Shift+S"))?,
            &PredefinedMenuItem::separator(app)?,
        ])?;
    }
    Ok(menu)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();

    // On Windows and Linux, opening a file starts the app again, with the
    // file's path: the app that is already open opens it instead.
    #[cfg(any(windows, target_os = "linux"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        open_files(app, args.into_iter().skip(1).map(|arg| Path::new(&cwd).join(arg)));
    }));

    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu).on_menu_event(|app, event| {
        let _ = app.emit("menu", event.id().as_ref());
    });

    builder
        .plugin(tauri_plugin_dialog::init())
        .manage(OpenedFiles::default())
        .setup(|app| {
            // Files to open given when the app starts (on macOS, they come
            // as `Opened` events instead).
            open_files(app.handle(), std::env::args_os().skip(1).map(PathBuf::from));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            take_opened_files,
            open_files_dialog,
            read_text_file,
            write_text_file,
            save_file_as,
        ])
        .build(tauri::generate_context!())
        .expect("error while starting vimath")
        .run(|_app, _event| {
            // Files opened from Finder, or dropped on the app's icon.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = _event {
                open_files(_app, urls.into_iter().filter_map(|url| url.to_file_path().ok()));
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_markdown_and_text_files() {
        assert!(text_file("/notes/limits.md").is_ok());
        assert!(text_file("C:\\notes\\Limits.MARKDOWN").is_ok());
        assert!(text_file("/notes/todo.txt").is_ok());
        assert!(text_file("/Users/me/.zshrc").is_err());
        assert!(text_file("/notes/script.sh").is_err());
        assert!(text_file("/notes/README").is_err());
    }

    #[test]
    fn full_paths_of_files_only() {
        let dir = std::env::temp_dir().join("vimath-test-full-path");
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("note.md");
        std::fs::write(&file, "x").unwrap();
        let roundabout = dir.join("..").join("vimath-test-full-path").join("note.md");
        assert_eq!(full_path(&roundabout), full_path(&file));
        assert!(full_path(&file).unwrap().ends_with("note.md"));
        assert_eq!(full_path(&dir), None);
        assert_eq!(full_path(&dir.join("missing.md")), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
