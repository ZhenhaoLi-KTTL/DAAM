#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bootstrap;
mod runtime;
mod shutdown;
mod win_process;
mod windows;

use std::sync::Mutex;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::webview::NewWindowResponse;
use tauri::{
    Manager, RunEvent, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_SETFOREGROUND};

use bootstrap::Settings;
use runtime::{Backend, RuntimeConfig};

use windows::{
    open_workbench_window, recall_pet, recall_pet_window, show_workbench, sync_bubble_anchor,
    toggle_bubble, WINDOW_LABELS,
};
type Runtime = Mutex<Option<Backend>>;

#[tauri::command]
fn get_runtime_config(
    window: WebviewWindow,
    runtime: State<'_, Runtime>,
) -> Result<RuntimeConfig, String> {
    if !WINDOW_LABELS.contains(&window.label()) {
        return Err("window is not allowed to access DAAM runtime configuration".into());
    }
    runtime
        .lock()
        .map_err(|_| "DAAM runtime lock failed".to_owned())?
        .as_ref()
        .map(|backend| backend.config().clone())
        .ok_or_else(|| "DAAM runtime is stopping".to_owned())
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
    let menu = Menu::with_items(app, &[&open, &bubble, &recall, &quit])?;
    let mut tray = TrayIconBuilder::new()
        .tooltip("DAAM")
        .menu(&menu)
        .on_menu_event(|app, event| {
            let result = match event.id.as_ref() {
                "open" => show_workbench(app),
                "bubble" => toggle_bubble(app),
                "recall_pet" => recall_pet(app),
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
    if let Some(runtime) = app.try_state::<Runtime>() {
        let backend = runtime.lock().ok().and_then(|mut entry| entry.take());
        if let Some(backend) = backend {
            if let Err(error) = backend.stop() {
                eprintln!("DAAM backend shutdown used Job Object cleanup: {error}");
            }
        }
    }
}

fn start_backend_and_windows(
    app: &tauri::App,
    settings: &Settings,
) -> Result<(), Box<dyn std::error::Error>> {
    let backend = Backend::start(settings)?;
    app.manage(Runtime::new(Some(backend)));
    if let Err(error) = setup_windows(app, settings) {
        stop_backend(app.handle());
        return Err(error.into());
    }
    Ok(())
}

fn run() -> Result<(), Box<dyn std::error::Error>> {
    let settings = Settings::load()?;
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
    if !settings.allow_multi_instance {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Err(error) = show_workbench(app) {
                eprintln!("DAAM could not open the workbench: {error}");
            }
        }));
    }
    builder
        .invoke_handler(tauri::generate_handler![
            get_runtime_config,
            sync_bubble_anchor,
            open_workbench_window,
            recall_pet_window,
        ])
        .setup(move |app| {
            if let Err(error) = start_backend_and_windows(app, &settings) {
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
        .build(context)?
        .run(|app, event| {
            if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
                stop_backend(app);
            }
        });
    Ok(())
}

fn report_startup_error(error: &dyn std::error::Error) {
    eprintln!("DAAM startup failed: {error}");
    let title: Vec<u16> = "DAAM 启动失败".encode_utf16().chain([0]).collect();
    let message: Vec<u16> = error.to_string().encode_utf16().chain([0]).collect();
    // Startup can fail before Tauri has a window to own the error dialog.
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            message.as_ptr(),
            title.as_ptr(),
            MB_ICONERROR | MB_SETFOREGROUND,
        );
    }
}

fn main() {
    if let Err(error) = run() {
        report_startup_error(error.as_ref());
        std::process::exit(1);
    }
}
