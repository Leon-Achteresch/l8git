use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
#[cfg(target_os = "macos")]
use tauri::Emitter;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, State, Theme, WebviewWindow};
use tokio::sync::oneshot;

use crate::git;

#[cfg(target_os = "macos")]
mod fullscreen;
#[cfg(target_os = "macos")]
mod picture;

const MAX_INLINE_REPO: usize = 2 * 1024 * 1024;
#[cfg(not(target_os = "macos"))]
const MAX_VIEW: usize = 3 * 1024 * 1024;
const STATUS_GRACE: std::time::Duration = std::time::Duration::from_millis(250);
const LIGHT: tauri::webview::Color = tauri::webview::Color(245, 243, 238, 255);
const DARK: tauri::webview::Color = tauri::webview::Color(14, 14, 18, 255);

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
struct Place {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Geometry {
    place: Option<Place>,
    maximized: bool,
    fullscreen: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Remembered {
    repo: Option<String>,
    hide_t3_checkpoints: bool,
    theme: Option<Theme>,
    view: String,
    window: Geometry,
}

type RepoReply = Option<String>;

pub struct Boot {
    dir: Option<PathBuf>,
    version: String,
    remembered: Remembered,
    repo: Option<oneshot::Receiver<RepoReply>>,
    #[cfg(target_os = "macos")]
    picture: Option<std::sync::mpsc::Receiver<Option<picture::Picture>>>,
}

pub struct Startup {
    dir: Option<PathBuf>,
    version: String,
    remembered: Mutex<Remembered>,
    repo: Mutex<Option<oneshot::Receiver<RepoReply>>>,
}

#[derive(Default)]
pub struct OpenRequests(Mutex<Vec<String>>);

impl OpenRequests {
    pub fn from_args() -> Self {
        Self(Mutex::new(folders(
            std::env::args_os().skip(1).map(PathBuf::from),
        )))
    }
}

#[cfg(not(windows))]
fn full_path(path: &Path) -> std::io::Result<PathBuf> {
    path.canonicalize()
}

#[cfg(windows)]
fn full_path(path: &Path) -> std::io::Result<PathBuf> {
    Ok(std::path::absolute(path)?.components().collect())
}

fn folders(paths: impl Iterator<Item = PathBuf>) -> Vec<String> {
    paths
        .filter(|path| path.is_dir())
        .filter_map(|path| full_path(&path).ok()?.into_os_string().into_string().ok())
        .collect()
}

fn versioned(version: &str, view: &str) -> String {
    format!("{version} {view}")
}

fn startup_dir(identifier: &str) -> Option<PathBuf> {
    dirs::cache_dir().map(|dir| dir.join(identifier).join("startup"))
}

fn write_private(dir: &Path, name: &str, bytes: &[u8]) -> std::io::Result<()> {
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
        builder.mode(0o700);
        options.mode(0o600);
    }
    builder.create(dir)?;
    let temporary = dir.join(format!("{name}.{}.tmp", std::process::id()));
    let written = options
        .open(&temporary)
        .and_then(|mut file| file.write_all(bytes))
        .and_then(|()| std::fs::rename(&temporary, dir.join(name)));
    if written.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    written
}

fn read_remembered(dir: &Path) -> Remembered {
    std::fs::read(dir.join("state.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RepoSnapshot<'a> {
    path: &'a str,
    hide_t3_checkpoints: bool,
    info: git::RepoInfo,
    status: Option<git::FullStatus>,
}

fn read_repo(path: String, hide_t3_checkpoints: bool) -> oneshot::Receiver<RepoReply> {
    let (reply, receiver) = oneshot::channel();
    tauri::async_runtime::spawn(async move {
        let status = tauri::async_runtime::spawn(git::repo_full_status(path.clone()));
        let info = git::open_repo(path.clone(), Some(hide_t3_checkpoints)).await;
        let status = tokio::time::timeout(STATUS_GRACE, status).await;
        let snapshot = info.ok().and_then(|info| {
            serde_json::to_string(&RepoSnapshot {
                path: &path,
                hide_t3_checkpoints,
                info,
                status: status.ok().and_then(|done| done.ok()?.ok()),
            })
            .ok()
        });
        let _ = reply.send(snapshot);
    });
    receiver
}

pub fn begin(config: &tauri::Config) -> Boot {
    let dir = startup_dir(&config.identifier);
    let version = config.version.clone().unwrap_or_default();
    let remembered = dir.as_deref().map(read_remembered).unwrap_or_default();
    #[cfg(target_os = "macos")]
    let picture = dir
        .as_deref()
        .filter(|_| !remembered.view.is_empty())
        .map(|dir| picture::load(dir, &versioned(&version, &remembered.view)));
    let repo = remembered
        .repo
        .clone()
        .filter(|path| Path::new(path).is_absolute())
        .map(|path| read_repo(path, remembered.hide_t3_checkpoints));
    Boot {
        dir,
        version,
        remembered,
        repo,
        #[cfg(target_os = "macos")]
        picture,
    }
}

fn reachable(place: Place, monitors: &[(f64, f64, f64, f64)]) -> Option<Place> {
    const ENOUGH: f64 = 0.98;
    let values = [place.x, place.y, place.width, place.height];
    if values.iter().any(|value| !value.is_finite()) || place.width < 400.0 || place.height < 300.0
    {
        return None;
    }
    let shown = |&(x, y, width, height): &(f64, f64, f64, f64)| {
        let across = (place.x + place.width).min(x + width) - place.x.max(x);
        let down = (place.y + place.height).min(y + height) - place.y.max(y);
        across.max(0.0) * down.max(0.0)
    };
    let total: f64 = monitors.iter().map(shown).sum();
    if total >= place.width * place.height * ENOUGH {
        return Some(place);
    }
    let &(x, y, width, height) = monitors
        .iter()
        .filter(|monitor| shown(monitor) > 0.0)
        .max_by(|a, b| shown(a).total_cmp(&shown(b)))?;
    let size = (place.width.min(width), place.height.min(height));
    Some(Place {
        x: place.x.clamp(x, x + width - size.0),
        y: place.y.clamp(y, y + height - size.1),
        width: size.0,
        height: size.1,
    })
}

fn boot_script(
    repo: Option<&str>,
    pending: bool,
    view: Option<&str>,
    resume: Option<&str>,
) -> String {
    let text =
        |value: Option<&str>| serde_json::to_string(&value).unwrap_or_else(|_| "null".into());
    format!(
        "window.__L8GIT_STARTUP__={{repo:{},pending:{pending},view:{},resume:{}}};",
        repo.unwrap_or("null"),
        text(view),
        text(resume),
    )
}

pub fn open_window(app: &tauri::App, boot: Boot) -> tauri::Result<()> {
    let mut config = app
        .config()
        .app
        .windows
        .first()
        .cloned()
        .unwrap_or_default();
    let monitors: Vec<_> = app
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|monitor| {
            let scale = monitor.scale_factor();
            let position = monitor.position().to_logical::<f64>(scale);
            let size = monitor.size().to_logical::<f64>(scale);
            (position.x, position.y, size.width, size.height)
        })
        .collect();
    let geometry = boot.remembered.window;
    config.maximized = geometry.maximized;
    config.fullscreen = geometry.fullscreen;
    if let Some(place) = geometry.place.and_then(|place| reachable(place, &monitors)) {
        config.center = false;
        config.x = Some(place.x);
        config.y = Some(place.y);
        config.width = place.width;
        config.height = place.height;
    }

    config.theme = boot.remembered.theme;

    let mut repo = boot.repo;
    let ready = repo.as_mut().and_then(|receiver| receiver.try_recv().ok());
    if ready.is_some() {
        repo = None;
    }
    let inline = ready.flatten().filter(|json| json.len() <= MAX_INLINE_REPO);
    #[cfg(target_os = "macos")]
    let picture = boot
        .picture
        .and_then(|receiver| {
            receiver
                .recv_timeout(std::time::Duration::from_millis(60))
                .ok()
        })
        .flatten();
    #[cfg(target_os = "macos")]
    let (view, resume) = (
        None,
        picture
            .as_ref()
            .and_then(|picture| picture.resume.as_deref()),
    );
    #[cfg(not(target_os = "macos"))]
    let saved = boot
        .dir
        .as_deref()
        .and_then(|dir| read_view(dir, &versioned(&boot.version, &boot.remembered.view)));
    #[cfg(not(target_os = "macos"))]
    let (view, resume) = saved.as_ref().map_or((None, None), |saved| {
        (Some(saved.html.as_str()), saved.resume.as_deref())
    });

    let window = tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?
        .initialization_script(boot_script(inline.as_deref(), repo.is_some(), view, resume))
        .build()?;
    let dark = matches!(window.theme(), Ok(Theme::Dark));
    let _ = window.set_background_color(Some(if dark { DARK } else { LIGHT }));

    #[cfg(target_os = "macos")]
    {
        let fits = !config.fullscreen && boot.remembered.view.starts_with('d') == dark;
        picture::attach(&window, picture.filter(|_| fits));
        fullscreen::keep_keyboard(&window);
        let handle = app.handle().clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(4));
            let _ = handle.run_on_main_thread(picture::uncover);
        });
    }

    app.manage(Startup {
        dir: boot.dir,
        version: boot.version,
        remembered: Mutex::new(boot.remembered),
        repo: Mutex::new(repo),
    });
    Ok(())
}

fn current_place(window: &WebviewWindow) -> Option<Place> {
    let scale = window.scale_factor().ok()?;
    let position: LogicalPosition<f64> = window.outer_position().ok()?.to_logical(scale);
    let size: LogicalSize<f64> = window.inner_size().ok()?.to_logical(scale);
    Some(Place {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    })
}

fn current_geometry(window: &WebviewWindow, previous: Geometry) -> Geometry {
    if window.is_minimized().unwrap_or(false) || !window.is_visible().unwrap_or(false) {
        return previous;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    let fullscreen = window.is_fullscreen().unwrap_or(false);
    let covers = fullscreen || (maximized && cfg!(not(target_os = "macos")));
    Geometry {
        place: if covers {
            previous.place
        } else {
            current_place(window)
        },
        maximized: if fullscreen {
            previous.maximized
        } else {
            maximized
        },
        fullscreen,
    }
}

impl Startup {
    fn update(&self, change: impl FnOnce(&mut Remembered)) {
        let Ok(mut remembered) = self.remembered.lock() else {
            return;
        };
        let before = remembered.clone();
        change(&mut remembered);
        if *remembered == before {
            return;
        }
        if let (Some(dir), Ok(bytes)) = (&self.dir, serde_json::to_vec(&*remembered)) {
            let _ = write_private(dir, "state.json", &bytes);
        }
    }

    fn remember(&self, state: StartupState) {
        self.update(|remembered| {
            remembered.repo = state.repo;
            remembered.hide_t3_checkpoints = state.hide_t3_checkpoints;
            remembered.theme = state.theme;
            remembered.view = state.view;
        });
    }
}

fn remember_window(window: &WebviewWindow) {
    if let Some(startup) = window.try_state::<Startup>() {
        startup
            .update(|remembered| remembered.window = current_geometry(window, remembered.window));
    }
}

pub fn on_run_event(app: &AppHandle, event: tauri::RunEvent) {
    match event {
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Focused(false),
            ..
        } if label == "main" => {
            if let Some(window) = app.get_webview_window("main") {
                remember_window(&window);
            }
        }
        #[cfg(not(target_os = "macos"))]
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::CloseRequested { .. },
            ..
        } if label == "main" => {
            if let Some(window) = app.get_webview_window("main") {
                remember_window(&window);
            }
        }
        #[cfg(target_os = "macos")]
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::CloseRequested { api, .. },
            ..
        } if label == "main" => {
            if let Some(window) = app.get_webview_window("main") {
                api.prevent_close();
                if window.is_fullscreen().unwrap_or(false) {
                    let page = window.clone();
                    fullscreen::leave(&window, move || hide(&page));
                } else {
                    hide(&window);
                }
            }
        }
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Opened { urls } => {
            let opened = folders(urls.iter().filter_map(|url| url.to_file_path().ok()));
            if let Ok(mut requests) = app.state::<OpenRequests>().0.lock() {
                requests.extend(opened);
            }
            let _ = app.emit("open-requests", ());
            reopen(app);
        }
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => reopen(app),
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Exit => leave(app),
        _ => {}
    }
}

#[cfg(target_os = "macos")]
fn picture_place(app: &AppHandle) -> Option<(PathBuf, String)> {
    let startup = app.try_state::<Startup>()?;
    Some((startup.dir.clone()?, startup.version.clone()))
}

#[cfg(target_os = "macos")]
fn hide(window: &WebviewWindow) {
    use std::sync::atomic::{AtomicBool, Ordering};
    remember_window(window);
    let hidden = std::sync::Arc::new(AtomicBool::new(false));
    let once = {
        let window = window.clone();
        move || {
            if !hidden.swap(true, Ordering::SeqCst) {
                let _ = window.hide();
            }
        }
    };
    let app = window.app_handle().clone();
    let late = once.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(400));
        let _ = app.run_on_main_thread(late);
    });
    match picture_place(window.app_handle()) {
        Some((dir, version)) => picture::capture(dir, version, once),
        None => once(),
    }
}

#[cfg(target_os = "macos")]
fn leave(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    remember_window(&window);
    let shown = window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false);
    let state = picture_place(app)
        .filter(|_| shown)
        .and_then(|(dir, version)| picture::capture_now(&dir, &version));
    if let Some(state) = state {
        app.state::<Startup>().remember(state);
    }
}

#[cfg(target_os = "macos")]
fn reopen(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg(not(target_os = "macos"))]
#[derive(Serialize, Deserialize)]
struct SavedView {
    view: String,
    html: String,
    resume: Option<String>,
}

#[cfg(not(target_os = "macos"))]
fn read_view(dir: &Path, view: &str) -> Option<SavedView> {
    let bytes = std::fs::read(dir.join("view.json")).ok()?;
    let saved: SavedView = serde_json::from_slice(&bytes).ok()?;
    (saved.view == view).then_some(saved)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupState {
    repo: Option<String>,
    hide_t3_checkpoints: bool,
    theme: Option<Theme>,
    view: String,
}

#[tauri::command]
pub async fn startup_remember(
    startup: State<'_, Startup>,
    state: StartupState,
    html: Option<String>,
    resume: Option<String>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    drop((html, resume));
    #[cfg(not(target_os = "macos"))]
    if let (Some(dir), Some(html)) = (&startup.dir, html.filter(|html| html.len() <= MAX_VIEW)) {
        let view = versioned(&startup.version, &state.view);
        let bytes = serde_json::to_vec(&SavedView { view, html, resume })
            .map_err(|error| error.to_string())?;
        write_private(dir, "view.json", &bytes).map_err(|error| error.to_string())?;
    }
    startup.remember(state);
    Ok(())
}

#[tauri::command]
pub async fn startup_repository(
    startup: State<'_, Startup>,
) -> Result<Option<Box<RawValue>>, String> {
    let receiver = startup.repo.lock().ok().and_then(|mut repo| repo.take());
    let Some(receiver) = receiver else {
        return Ok(None);
    };
    Ok(receiver
        .await
        .ok()
        .flatten()
        .and_then(|json| RawValue::from_string(json).ok()))
}

#[tauri::command]
pub fn take_open_requests(requests: State<'_, OpenRequests>) -> Vec<String> {
    requests
        .0
        .lock()
        .map(|mut requests| std::mem::take(&mut *requests))
        .unwrap_or_default()
}

#[tauri::command]
pub fn startup_painted() {
    #[cfg(target_os = "macos")]
    picture::uncover();
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: (f64, f64, f64, f64) = (0.0, 0.0, 1512.0, 982.0);

    fn at(x: f64, y: f64) -> Place {
        Place {
            x,
            y,
            width: 1200.0,
            height: 800.0,
        }
    }

    #[test]
    fn window_returns_to_its_place_and_is_never_cut_off() {
        let beside = (1512.0, 0.0, 1920.0, 1080.0);
        assert_eq!(reachable(at(100.0, 60.0), &[SCREEN]), Some(at(100.0, 60.0)));
        assert_eq!(
            reachable(at(1600.0, 100.0), &[SCREEN, beside]),
            Some(at(1600.0, 100.0))
        );
        assert_eq!(
            reachable(at(900.0, 100.0), &[SCREEN, beside]),
            Some(at(900.0, 100.0))
        );
        assert_eq!(
            reachable(at(1080.0, 289.0), &[SCREEN]),
            Some(at(312.0, 182.0))
        );
        assert_eq!(reachable(at(-1100.0, -20.0), &[SCREEN]), Some(at(0.0, 0.0)));
        assert_eq!(
            reachable(at(100.0, 60.0), &[(0.0, 0.0, 1024.0, 640.0)]),
            Some(Place {
                x: 0.0,
                y: 0.0,
                width: 1024.0,
                height: 640.0
            })
        );
    }

    #[test]
    fn window_is_centered_when_its_place_is_gone() {
        assert_eq!(reachable(at(1600.0, 100.0), &[SCREEN]), None);
        assert_eq!(reachable(at(f64::NAN, 0.0), &[SCREEN]), None);
        assert_eq!(
            reachable(
                Place {
                    width: 10.0,
                    ..at(0.0, 0.0)
                },
                &[SCREEN]
            ),
            None
        );
        assert_eq!(reachable(at(0.0, 0.0), &[]), None);
    }

    #[test]
    fn state_survives_a_round_trip_and_damage() {
        let dir = std::env::temp_dir().join(format!("l8git-startup-{}", std::process::id()));
        assert_eq!(read_remembered(&dir), Remembered::default());
        let remembered = Remembered {
            repo: Some("/tmp/repo".into()),
            hide_t3_checkpoints: true,
            theme: Some(Theme::Dark),
            view: "key".into(),
            window: Geometry {
                place: Some(at(5.0, 6.0)),
                maximized: true,
                fullscreen: false,
            },
        };
        write_private(
            &dir,
            "state.json",
            &serde_json::to_vec(&remembered).unwrap(),
        )
        .unwrap();
        assert_eq!(read_remembered(&dir), remembered);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&dir), 0o700);
            assert_eq!(mode(&dir.join("state.json")), 0o600);
        }
        write_private(&dir, "state.json", b"{broken").unwrap();
        assert_eq!(read_remembered(&dir), Remembered::default());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn only_existing_folders_are_opened() {
        let dir = std::env::temp_dir();
        let file = dir.join(format!("l8git-open-{}", std::process::id()));
        std::fs::write(&file, "").unwrap();
        let asked = [
            dir.clone(),
            file.clone(),
            dir.join("l8git-missing"),
            PathBuf::from("--flag"),
        ];
        let opened = folders(asked.into_iter());
        assert_eq!(opened.len(), 1);
        assert!(!opened[0].starts_with(r"\\?\"));
        assert_eq!(
            Path::new(&opened[0]).canonicalize().unwrap(),
            dir.canonicalize().unwrap()
        );
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn boot_script_quotes_saved_markup() {
        let script = boot_script(
            Some(r#"{"path":"/r"}"#),
            false,
            Some("<b class=\"x\">\n</b>"),
            Some("{}"),
        );
        assert_eq!(
            script,
            r#"window.__L8GIT_STARTUP__={repo:{"path":"/r"},pending:false,view:"<b class=\"x\">\n</b>",resume:"{}"};"#
        );
        assert_eq!(
            boot_script(None, true, None, None),
            "window.__L8GIT_STARTUP__={repo:null,pending:true,view:null,resume:null};"
        );
    }
}
