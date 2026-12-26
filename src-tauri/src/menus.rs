use crate::keyboard;
use crate::references::{editing_action, EditingAction};
use crate::space_windows;
use crate::state::DesktopState;
use tauri::{Emitter, Manager};

pub fn install(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::menu::{MenuBuilder, MenuItem, PredefinedMenuItem, SubmenuBuilder};

    let new = MenuItem::with_id(app, "new", "New", true, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "Open…", true, None::<&str>)?;
    let save = MenuItem::with_id(app, "save", "Save", true, None::<&str>)?;
    let save_as = MenuItem::with_id(app, "save-as", "Save As…", true, None::<&str>)?;
    let comment = MenuItem::with_id(app, "comment", "Add aside", true, None::<&str>)?;
    let focus = MenuItem::with_id(app, "focus", "Focus Mode", true, None::<&str>)?;
    let application = SubmenuBuilder::new(app, "ink and butter")
        .item(&PredefinedMenuItem::about(
            app,
            Some("About ink and butter"),
            None,
        )?)
        .separator()
        .item(&PredefinedMenuItem::hide(app, None)?)
        .item(&PredefinedMenuItem::hide_others(app, None)?)
        .separator()
        .item(&MenuItem::with_id(
            app,
            "close",
            "Quit ink and butter",
            true,
            None::<&str>,
        )?)
        .build()?;
    let file = SubmenuBuilder::new(app, "File")
        .items(&[&new, &open, &save, &save_as])
        .item(&MenuItem::with_id(
            app,
            "window-close",
            "Close Window",
            true,
            None::<&str>,
        )?)
        .item(&MenuItem::with_id(
            app,
            "preview",
            "Open Published Output",
            true,
            None::<&str>,
        )?)
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .item(&MenuItem::with_id(app, "undo", "Undo", true, None::<&str>)?)
        .item(&MenuItem::with_id(app, "redo", "Redo", true, None::<&str>)?)
        .separator()
        .item(&MenuItem::with_id(app, "cut", "Cut", true, None::<&str>)?)
        .item(&MenuItem::with_id(app, "copy", "Copy", true, None::<&str>)?)
        .item(&MenuItem::with_id(
            app,
            "paste",
            "Paste",
            true,
            None::<&str>,
        )?)
        .item(&MenuItem::with_id(
            app,
            "select-all",
            "Select All",
            true,
            None::<&str>,
        )?)
        .separator()
        .item(&MenuItem::with_id(
            app,
            "find",
            "Find…",
            true,
            None::<&str>,
        )?)
        .item(&comment)
        .item(&MenuItem::with_id(
            app,
            "selection-comment",
            "Send Selection as Aside",
            true,
            None::<&str>,
        )?)
        .item(&MenuItem::with_id(
            app,
            "comment-document",
            "Add file aside",
            true,
            None::<&str>,
        )?)
        .item(&MenuItem::with_id(
            app,
            "comment-region",
            "Comment on Region…",
            true,
            None::<&str>,
        )?)
        .item(&MenuItem::with_id(
            app,
            "resolve-asides",
            "Resolve All Asides",
            true,
            None::<&str>,
        )?)
        .item(&MenuItem::with_id(
            app,
            "accept-asides",
            "Accept All Suggestions",
            true,
            None::<&str>,
        )?)
        .build()?;
    let view = SubmenuBuilder::new(app, "View")
        .item(&MenuItem::with_id(
            app,
            "commands",
            "Commands…",
            true,
            None::<&str>,
        )?)
        .item(&MenuItem::with_id(
            app,
            "project-search",
            "Search Project…",
            true,
            None::<&str>,
        )?)
        .item(&MenuItem::with_id(
            app,
            "sidebar",
            "Toggle Library",
            true,
            None::<&str>,
        )?)
        .separator()
        .item(&MenuItem::with_id(
            app,
            "text-larger",
            "Larger Text",
            true,
            None::<&str>,
        )?)
        .item(&MenuItem::with_id(
            app,
            "text-smaller",
            "Smaller Text",
            true,
            None::<&str>,
        )?)
        .item(&MenuItem::with_id(
            app,
            "text-reset",
            "Default Text Size",
            true,
            None::<&str>,
        )?)
        .separator()
        .item(&MenuItem::with_id(
            app,
            "activity",
            "Activity",
            true,
            None::<&str>,
        )?)
        .item(&focus)
        .separator()
        .item(&PredefinedMenuItem::fullscreen(app, None)?)
        .build()?;
    app.set_menu(
        MenuBuilder::new(app)
            .items(&[&application, &file, &edit, &view])
            .build()?,
    )?;
    keyboard::apply(
        app.handle(),
        &app.state::<DesktopState>()
            .configuration
            .lock()
            .map_err(|error| error.to_string())?
            .snapshot()
            .effective,
    )?;
    app.on_menu_event(|app, event| {
        let editing = match event.id().as_ref() {
            "cut" => Some(EditingAction::Cut),
            "copy" => Some(EditingAction::Copy),
            "paste" => Some(EditingAction::Paste),
            "select-all" => Some(EditingAction::SelectAll),
            _ => None,
        };
        if let Some(action) = editing {
            if let Some(window) = app
                .webview_windows()
                .into_values()
                .find(|window| window.is_focused().unwrap_or(false))
            {
                let _ = editing_action(window, action);
            }
            return;
        }
        if [
            "comment",
            "comment-document",
            "resolve-asides",
            "window-close",
            "undo",
            "redo",
            "find",
        ]
        .contains(&event.id().as_ref())
        {
            if let Some(window) = app
                .webview_windows()
                .values()
                .find(|window| window.label() == "preview" && window.is_focused().unwrap_or(false))
            {
                let _ = window.emit_to(window.label(), "inknb-preview-menu", event.id().as_ref());
                return;
            }
        }
        if let Ok(window) = space_windows::writing_window(app) {
            let _ = window.emit_to(window.label(), "inknb-menu", event.id().as_ref());
        } else if event.id().as_ref() == "close" {
            let _ = app.emit_to("host", "inknb-quit", ());
        } else if event.id().as_ref() == "new" {
            let _ = app.emit_to("host", "inknb-open-default", ());
        }
    });
    Ok(())
}
