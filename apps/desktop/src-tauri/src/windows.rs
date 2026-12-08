//! Place the pet and its bubble in the usable area of the selected monitor.

use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, Monitor, PhysicalPosition, WebviewWindow,
};

pub(crate) const PET: &str = "pet_window";
pub(crate) const BUBBLE: &str = "bubble_window";
pub(crate) const WORKBENCH: &str = "workbench_window";
pub(crate) const WINDOW_LABELS: [&str; 3] = [PET, BUBBLE, WORKBENCH];
const BUBBLE_GAP: f64 = 12.0;

struct Bounds {
    origin: LogicalPosition<f64>,
    size: LogicalSize<f64>,
}

impl Bounds {
    fn work_area(monitor: &Monitor) -> Self {
        let work = monitor.work_area();
        let scale = monitor.scale_factor();
        Self {
            origin: work.position.to_logical(scale),
            size: work.size.to_logical(scale),
        }
    }

    fn clamp(
        &self,
        position: LogicalPosition<f64>,
        size: LogicalSize<f64>,
    ) -> LogicalPosition<f64> {
        LogicalPosition::new(
            position.x.clamp(
                self.origin.x,
                self.origin.x + (self.size.width - size.width).max(0.0),
            ),
            position.y.clamp(
                self.origin.y,
                self.origin.y + (self.size.height - size.height).max(0.0),
            ),
        )
    }
}

fn bubble_anchor(pet: &Bounds, bubble: LogicalSize<f64>, work: &Bounds) -> LogicalPosition<f64> {
    let right = pet.origin.x + pet.size.width + BUBBLE_GAP;
    let left = pet.origin.x - BUBBLE_GAP - bubble.width;
    let x = if right + bubble.width > work.origin.x + work.size.width && left >= work.origin.x {
        left
    } else {
        right
    };
    let y = pet.origin.y + (pet.size.height - bubble.height) / 2.0;
    work.clamp(LogicalPosition::new(x, y), bubble)
}

fn window(app: &AppHandle, label: &str) -> Result<WebviewWindow, String> {
    app.get_webview_window(label)
        .ok_or_else(|| format!("{label} is not available"))
}

fn move_to(
    window: &WebviewWindow,
    position: LogicalPosition<f64>,
    monitor: &Monitor,
) -> tauri::Result<()> {
    // Tao converts a logical set_position using the window's current DPI. Account for a move
    // between differently scaled monitors by translating through desktop physical pixels.
    let physical: PhysicalPosition<i32> = position.to_physical(monitor.scale_factor());
    window.set_position(physical.to_logical::<f64>(window.scale_factor()?))
}

fn place_bubble(
    pet: &WebviewWindow,
    bubble: &WebviewWindow,
    monitor: &Monitor,
    pet_position: LogicalPosition<f64>,
    width: Option<f64>,
    height: Option<f64>,
) -> tauri::Result<()> {
    let scale = monitor.scale_factor();
    let work = Bounds::work_area(monitor);
    let pet = Bounds {
        origin: pet_position,
        size: pet.outer_size()?.to_logical(pet.scale_factor()?),
    };
    let current = bubble
        .outer_size()?
        .to_logical::<f64>(bubble.scale_factor()?);
    let size = LogicalSize::new(
        width.unwrap_or(current.width).min(work.size.width),
        height.unwrap_or(current.height).min(work.size.height),
    );
    move_to(bubble, bubble_anchor(&pet, size, &work), monitor)?;
    bubble.set_size(size.to_physical::<u32>(scale))?;
    bubble.show()
}

fn update_bubble(
    app: &AppHandle,
    visible: bool,
    width: Option<f64>,
    height: Option<f64>,
) -> Result<(), String> {
    let bubble = window(app, BUBBLE)?;
    if !visible {
        return bubble.hide().map_err(|error| error.to_string());
    }
    let pet = window(app, PET)?;
    let monitor = pet
        .current_monitor()
        .and_then(|monitor| match monitor {
            Some(monitor) => Ok(Some(monitor)),
            None => pet.primary_monitor(),
        })
        .map_err(|error| error.to_string())?
        .ok_or("No monitor is available for the pet")?;
    let position = pet
        .outer_position()
        .map_err(|error| error.to_string())?
        .to_logical(monitor.scale_factor());
    place_bubble(&pet, &bubble, &monitor, position, width, height)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn sync_bubble_anchor(
    caller: WebviewWindow,
    app: AppHandle,
    visible: bool,
    width: Option<f64>,
    height: Option<f64>,
) -> Result<(), String> {
    if !matches!(caller.label(), PET | BUBBLE) {
        return Err("window is not allowed to anchor the bubble".into());
    }
    if width.is_some_and(|width| !(120.0..=600.0).contains(&width))
        || height.is_some_and(|height| !(80.0..=480.0).contains(&height))
    {
        return Err("bubble dimensions are outside the allowed range".into());
    }
    update_bubble(&app, visible, width, height)
}

pub(crate) fn show_workbench(app: &AppHandle) -> Result<(), String> {
    let window = window(app, WORKBENCH)?;
    window
        .unminimize()
        .and_then(|()| window.show())
        .and_then(|()| window.set_focus())
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn open_workbench_window(caller: WebviewWindow, app: AppHandle) -> Result<(), String> {
    if !matches!(caller.label(), PET | BUBBLE) {
        return Err("window is not allowed to open the workbench".into());
    }
    show_workbench(&app)
}

pub(crate) fn recall_pet(app: &AppHandle) -> Result<(), String> {
    let pet = window(app, PET)?;
    let monitor = pet
        .primary_monitor()
        .map_err(|error| error.to_string())?
        .ok_or("No primary monitor is available")?;
    let work = Bounds::work_area(&monitor);
    let size = pet
        .outer_size()
        .and_then(|size| Ok(size.to_logical::<f64>(pet.scale_factor()?)))
        .map_err(|error| error.to_string())?;
    let position = work.clamp(
        LogicalPosition::new(
            work.origin.x + (work.size.width - size.width) / 2.0,
            work.origin.y + (work.size.height - size.height) / 2.0,
        ),
        size,
    );
    move_to(&pet, position, &monitor)
        .and_then(|()| pet.show())
        .map_err(|error| error.to_string())?;
    let bubble = window(app, BUBBLE)?;
    if bubble.is_visible().map_err(|error| error.to_string())? {
        place_bubble(&pet, &bubble, &monitor, position, None, None)
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn recall_pet_window(caller: WebviewWindow, app: AppHandle) -> Result<(), String> {
    if caller.label() != WORKBENCH {
        return Err("window is not allowed to recall the pet".into());
    }
    recall_pet(&app)
}

pub(crate) fn toggle_bubble(app: &AppHandle) -> Result<(), String> {
    let bubble = window(app, BUBBLE)?;
    let visible = bubble.is_visible().map_err(|error| error.to_string())?;
    update_bubble(app, !visible, None, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bounds(x: f64, y: f64, width: f64, height: f64) -> Bounds {
        Bounds {
            origin: LogicalPosition::new(x, y),
            size: LogicalSize::new(width, height),
        }
    }

    #[test]
    fn anchors_right_then_left_and_clamps_above_taskbar() {
        let work = bounds(0.0, 0.0, 1000.0, 760.0);
        let bubble = LogicalSize::new(330.0, 140.0);
        let pet = bounds(200.0, 100.0, 180.0, 220.0);
        assert_eq!(
            bubble_anchor(&pet, bubble, &work),
            LogicalPosition::new(392.0, 140.0)
        );

        let pet = bounds(800.0, 700.0, 180.0, 220.0);
        assert_eq!(
            bubble_anchor(&pet, bubble, &work),
            LogicalPosition::new(458.0, 620.0)
        );
    }

    #[test]
    fn clamps_on_a_negative_origin_monitor_when_neither_side_fits() {
        let work = bounds(-500.0, -200.0, 500.0, 400.0);
        let pet = bounds(-340.0, -220.0, 180.0, 220.0);
        let bubble = LogicalSize::new(330.0, 300.0);
        assert_eq!(
            bubble_anchor(&pet, bubble, &work),
            LogicalPosition::new(-330.0, -200.0)
        );

        let oversized = LogicalSize::new(600.0, 480.0);
        assert_eq!(bubble_anchor(&pet, oversized, &work), work.origin);
    }
}
