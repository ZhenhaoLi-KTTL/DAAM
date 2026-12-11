#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bootstrap;
mod runtime;
mod shutdown;
mod win_process;
mod windows;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::webview::NewWindowResponse;
use tauri::{
    Emitter, Manager, RunEvent, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    MessageBoxW, MB_ICONERROR, MB_ICONINFORMATION, MB_SETFOREGROUND,
};

use bootstrap::Settings;
use runtime::{PublishedConfig, RestartReason, Runtime, RuntimeConfig};

use windows::{
    open_workbench_window, recall_pet, recall_pet_window, show_workbench, sync_bubble_anchor,
    toggle_bubble, WINDOW_LABELS,
};
type ManagedRuntime = Mutex<Runtime>;
const TRAY_ID: &str = "daam";
const RUNTIME_RESTARTED: &str = "daam://runtime-restarted";

#[derive(Default)]
struct ExitState {
    pending: AtomicBool,
    complete: AtomicBool,
}

#[derive(Clone, Copy)]
enum Rescue {
    Restart(RestartReason),
    ExportDiagnostics,
}

fn tray_rescue(app: &tauri::AppHandle, action: Rescue) -> Result<(), String> {
    let app = app.clone();
    std::thread::Builder::new()
        .name("daam-tray-rescue".into())
        .spawn(move || match perform_rescue(&app, action) {
            Ok(Some(path)) => show_message("DAAM 诊断包已导出", &path, MB_ICONINFORMATION),
            Ok(None) => (),
            Err(error) => show_message("DAAM 托盘操作失败", &error, MB_ICONERROR),
        })
        .map(|_| ())
        .map_err(|error| error.to_string())
}

fn perform_rescue(app: &tauri::AppHandle, action: Rescue) -> Result<Option<String>, String> {
    if app.state::<ExitState>().pending.load(Ordering::Acquire) {
        return Err("DAAM 正在退出".into());
    }
    match action {
        Rescue::Restart(reason) => {
            let (event, warning) = with_runtime(app, |runtime| runtime.restart(reason))?;
            app.emit(RUNTIME_RESTARTED, event)
                .map_err(|error| error.to_string())?;
            if let Some(error) = warning {
                return Err(format!("首次重启失败，已恢复原运行模式。\n{error}"));
            }
            Ok(None)
        }
        Rescue::ExportDiagnostics => app
            .state::<PublishedConfig>()
            .get()
            .ok_or_else(|| "DAAM 后端尚未启动".to_owned())?
            .export_diagnostics()
            .map(Some)
            .map_err(|error| error.to_string()),
    }
}

fn with_runtime<T>(
    app: &tauri::AppHandle,
    f: impl FnOnce(&mut Runtime) -> std::io::Result<T>,
) -> Result<T, String> {
    let state = app
        .try_state::<ManagedRuntime>()
        .ok_or("DAAM 后端尚未启动")?;
    let mut runtime = state
        .try_lock()
        .map_err(|_| "DAAM 正在处理另一个托盘操作")?;
    f(&mut runtime).map_err(|error| error.to_string())
}

#[tauri::command]
fn get_runtime_config(
    window: WebviewWindow,
    config: State<'_, PublishedConfig>,
) -> Result<RuntimeConfig, String> {
    if !WINDOW_LABELS.contains(&window.label()) {
        return Err("window is not allowed to access DAAM runtime configuration".into());
    }
    config
        .get()
        .ok_or_else(|| "DAAM runtime is unavailable".to_owned())
}

fn setup_windows(app: &tauri::App, settings: &Settings) -> tauri::Result<()> {
    let dev_origin = app
        .config()
        .build
        .dev_url
        .as_ref()
        .filter(|_| tauri::is_dev())
        .map(|url| url.origin());
    for (index, label) in WINDOW_LABELS.iter().enumerate() {
        let allowed_dev_origin = dev_origin.clone();
        let tool_window = index != 2;
        let (width, height) = [(180.0, 220.0), (330.0, 140.0), (960.0, 680.0)][index];
        WebviewWindowBuilder::new(app, *label, WebviewUrl::App("index.html".into()))
            .title("DAAM")
            .data_directory(settings.data_dir.join("WebView2"))
            .inner_size(width, height)
            .visible(index != 1)
            .focused(!tool_window)
            .focusable(index != 1)
            .minimizable(!tool_window)
            .decorations(!tool_window)
            .always_on_top(tool_window)
            .skip_taskbar(tool_window)
            .resizable(!tool_window)
            .on_navigation(move |url| {
                let origin = url.origin();
                origin.ascii_serialization() == "http://tauri.localhost"
                    || allowed_dev_origin.as_ref() == Some(&origin)
            })
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .build()?;
    }

    let open = MenuItem::with_id(app, "open", "打开工作台", true, None::<&str>)?;
    let bubble = MenuItem::with_id(app, "bubble", "显示/隐藏气泡窗", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出 DAAM", true, None::<&str>)?;
    let recall = MenuItem::with_id(app, "recall_pet", "召回桌宠", true, None::<&str>)?;
    let restart = MenuItem::with_id(app, "restart_backend", "重启后端", true, None::<&str>)?;
    let safe = MenuItem::with_id(
        app,
        "safe_mode_restart",
        "以安全模式重启",
        true,
        None::<&str>,
    )?;
    let diagnostics =
        MenuItem::with_id(app, "export_diagnostics", "导出诊断包", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &open,
            &bubble,
            &recall,
            &restart,
            &safe,
            &diagnostics,
            &quit,
        ],
    )?;
    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("DAAM")
        .menu(&menu)
        .on_menu_event(|app, event| {
            let result = match event.id.as_ref() {
                "open" => show_workbench(app),
                "bubble" => toggle_bubble(app),
                "recall_pet" => recall_pet(app),
                "restart_backend" => tray_rescue(app, Rescue::Restart(RestartReason::Restart)),
                "safe_mode_restart" => tray_rescue(app, Rescue::Restart(RestartReason::SafeMode)),
                "export_diagnostics" => tray_rescue(app, Rescue::ExportDiagnostics),
                "quit" => return app.exit(0),
                _ => return,
            };
            if let Err(error) = result {
                eprintln!("DAAM tray action failed: {error}");
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

fn stop_backend(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<ManagedRuntime>() {
        if let Ok(mut runtime) = state.lock() {
            if let Err(error) = runtime.close() {
                eprintln!("DAAM backend shutdown failed: {error}");
            }
        }
    }
}

fn start_backend_and_windows(
    app: &tauri::App,
    settings: &Settings,
) -> Result<(), Box<dyn std::error::Error>> {
    let safe_mode = std::env::var("DAAM_SAFE_MODE").as_deref() == Ok("1");
    let runtime = Runtime::start(settings.clone(), safe_mode)?;
    app.manage(runtime.published_config());
    app.manage(ManagedRuntime::new(runtime));
    if let Err(error) = setup_windows(app, settings) {
        stop_backend(app.handle());
        return Err(error.into());
    }
    Ok(())
}

fn build_app(settings: Settings) -> Result<tauri::App, Box<dyn std::error::Error>> {
    let mut context = tauri::generate_context!();
    if tauri::is_dev() {
        if !settings.dev_mode {
            return Err("the Tauri dev build requires DAAM_DEV_MODE=1".into());
        }
        if let Some(port) = std::env::var_os("DAAM_VITE_PORT").filter(|port| !port.is_empty()) {
            let port = port
                .to_str()
                .and_then(|port| port.trim().parse::<u16>().ok())
                .filter(|port| *port != 0)
                .ok_or("DAAM_VITE_PORT must be an integer from 1 to 65535")?;
            context.config_mut().build.dev_url = Some(format!("http://127.0.0.1:{port}").parse()?);
        }
    }
    let mut builder = tauri::Builder::default();
    #[cfg(test)]
    {
        builder = builder.any_thread();
    }
    if !settings.allow_multi_instance {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Err(error) = show_workbench(app) {
                eprintln!("DAAM could not open the workbench: {error}");
            }
        }));
    }
    Ok(builder
        .manage(ExitState::default())
        .invoke_handler(tauri::generate_handler![
            get_runtime_config,
            sync_bubble_anchor,
            open_workbench_window,
            recall_pet_window,
        ])
        .setup(move |app| {
            if let Err(error) = start_backend_and_windows(app, &settings) {
                if cfg!(test) {
                    return Err(error);
                }
                // Tauri panics on an error returned by this setup callback.
                report_startup_error(error.as_ref());
                app.handle().exit(1);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if WINDOW_LABELS.contains(&window.label()) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(context)?)
}

fn handle_run_event(app: &tauri::AppHandle, event: RunEvent) {
    if let RunEvent::ExitRequested { code, api, .. } = event {
        let exit = app.state::<ExitState>();
        if exit.complete.load(Ordering::Acquire) {
            return;
        }
        api.prevent_exit();
        if exit.pending.swap(true, Ordering::AcqRel) {
            return;
        }
        let worker_app = app.clone();
        let code = code.unwrap_or(0);
        let finish = move || {
            stop_backend(&worker_app);
            worker_app
                .state::<ExitState>()
                .complete
                .store(true, Ordering::Release);
            worker_app.exit(code);
        };
        if let Err(error) = std::thread::Builder::new()
            .name("daam-backend-shutdown".into())
            .spawn(finish.clone())
        {
            eprintln!("DAAM could not start the backend shutdown thread: {error}");
            finish();
        }
    }
}

fn run() -> Result<(), Box<dyn std::error::Error>> {
    build_app(Settings::load()?)?.run(handle_run_event);
    Ok(())
}

fn report_startup_error(error: &dyn std::error::Error) {
    eprintln!("DAAM startup failed: {error}");
    show_message("DAAM 启动失败", &error.to_string(), MB_ICONERROR);
}

fn show_message(title: &str, message: &str, icon: u32) {
    let title: Vec<u16> = title.encode_utf16().chain([0]).collect();
    let message: Vec<u16> = message.encode_utf16().chain([0]).collect();
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            message.as_ptr(),
            title.as_ptr(),
            icon | MB_SETFOREGROUND,
        );
    }
}

fn main() {
    if let Err(error) = run() {
        report_startup_error(error.as_ref());
        std::process::exit(1);
    }
}
