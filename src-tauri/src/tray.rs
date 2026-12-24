//! The words of the tray and of the menu bar, in the language of the person.
use orchevia_core::language::say;
use tauri::menu::{Menu, MenuItem};
use tauri::{AppHandle, Wry};

pub const ID: &str = "orchevia";

pub fn tooltip() -> String {
    say("Orchevia — local workflow automation")
}

pub fn menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let item = |id: &str, text: &str| MenuItem::with_id(app, id, say(text), true, None::<&str>);
    Menu::with_items(
        app,
        &[
            &item("show", "Show Orchevia")?,
            &item("quit", "Quit Orchevia")?,
        ],
    )
}

/// The menu bar of macOS. Its standard Quit (⌘Q) ends the app at once and
/// nothing can hold it, so Orchevia has its own, which works like Quit in the
/// tray. Both have the id `quit`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn menu_bar(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    use tauri::menu::MenuItemKind;
    let menu = Menu::default(app)?;
    if let Some(MenuItemKind::Submenu(own)) = menu.items()?.first() {
        // The standard one is the last of the app's own menu.
        if let Some(last) = own.items()?.len().checked_sub(1) {
            own.remove_at(last)?;
        }
        let keys = Some("CmdOrCtrl+Q");
        own.append(&MenuItem::with_id(
            app,
            "quit",
            say("Quit Orchevia"),
            true,
            keys,
        )?)?;
    }
    Ok(menu)
}

/// After the language changed. An app without a tray has nothing to change.
pub fn say_again(app: &AppHandle) {
    let changed = || -> tauri::Result<()> {
        #[cfg(target_os = "macos")]
        app.set_menu(menu_bar(app)?)?;
        if let Some(tray) = app.tray_by_id(ID) {
            tray.set_tooltip(Some(tooltip()))?;
            tray.set_menu(Some(menu(app)?))?;
        }
        Ok(())
    };
    if let Err(error) = changed() {
        eprintln!("[orchevia] the tray keeps its words: {error}");
    }
}
