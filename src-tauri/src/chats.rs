//! Conversations with customers for the interface (`orchevia_core::chats`).

use std::sync::Arc;

use orchevia_core::chats::{self, setup, Chat, LineInfo, Opened, Room, State as Answers};
use tauri::State;

use crate::commands::AppState;

type Result<T> = std::result::Result<T, String>;

fn plain<E: std::fmt::Display>(error: E) -> String {
    error.to_string()
}

/// Collect the messages of every connection that a watcher waits for. A new one
/// wakes the watchers, so a workflow starts at once.
pub fn start(state: &AppState) {
    let wake = Arc::clone(&state.scheduler_wake);
    let bell: chats::collect::Bell = Arc::new(move || wake.notify_one());
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn(chats::collect::keep_collecting(db, bell));
}

/// `find`: only those with these words. A page that says nothing gets the first
/// ones.
#[tauri::command]
pub fn list_chats(
    state: State<'_, AppState>,
    most: Option<usize>,
    find: Option<String>,
) -> Result<Vec<Chat>> {
    let most = most.unwrap_or(200);
    let words = find.unwrap_or_default();
    state.db.find_chats(&words, most).map_err(plain)
}

#[tauri::command]
pub fn open_chat(state: State<'_, AppState>, id: String, most: usize) -> Result<Option<Opened>> {
    state.db.open_chat(&id, most).map_err(plain)
}

/// `newest` is the newest message that the page showed. Without it, all of them
/// count as seen.
#[tauri::command]
pub fn chat_seen(state: State<'_, AppState>, id: String, newest: Option<i64>) -> Result<()> {
    match newest {
        Some(message) => state.db.chat_seen_to(&id, message),
        None => state.db.chat_seen(&id),
    }
    .map_err(plain)
}

/// Answer by hand. `file` is a path on this computer, so a paired browser
/// cannot give one (`dispatch.rs`).
#[tauri::command]
pub async fn answer_chat(
    state: State<'_, AppState>,
    id: String,
    text: String,
    file: Option<String>,
) -> Result<()> {
    let file = file.filter(|path| !path.is_empty());
    chats::answer(
        &state.db,
        &id,
        &text,
        file.as_deref().map(std::path::Path::new),
    )
    .await
}

/// Take a conversation over, or give it back to the workflows.
#[tauri::command]
pub fn set_chat_state(state: State<'_, AppState>, id: String, answers: Answers) -> Result<bool> {
    let changed = state.db.set_chat_state(&id, answers, "").map_err(plain)?;
    state.scheduler_wake.notify_one();
    Ok(changed)
}

#[tauri::command]
pub fn delete_chat(state: State<'_, AppState>, id: String) -> Result<bool> {
    state.db.delete_chat(&id).map_err(plain)
}

/// Fetch a file that came with a message when it is not here yet, and open it.
#[tauri::command]
pub async fn open_chat_file(
    state: State<'_, AppState>,
    id: String,
    message: i64,
    place: usize,
    reveal: bool,
) -> Result<()> {
    let path = chats::file(&state.db, &id, message, place).await?;
    tauri::async_runtime::spawn_blocking(move || {
        orchevia_core::outputs::open_received(&path, reveal)
    })
    .await
    .map_err(plain)?
}

/// How the collecting goes for each connection.
#[tauri::command]
pub fn chat_lines(state: State<'_, AppState>) -> Result<Vec<LineInfo>> {
    state.db.chat_lines().map_err(plain)
}

#[tauri::command]
pub async fn chat_rooms(
    state: State<'_, AppState>,
    app: String,
    account: String,
) -> Result<Vec<Room>> {
    chats::rooms(&state.db, &app, &account).await
}

/// Where Meta and Microsoft send messages to, if the person set that up.
#[tauri::command]
pub fn message_receiver(state: State<'_, AppState>) -> Result<Option<setup::ReceiverInfo>> {
    setup::info(&state.db)
}

/// The token is used once and kept nowhere.
#[tauri::command]
pub async fn set_up_message_receiver(
    state: State<'_, AppState>,
    token: String,
) -> Result<setup::ReceiverInfo> {
    setup::set_up(&state.db, &token).await
}

/// How many messages wait there.
#[tauri::command]
pub async fn check_message_receiver(state: State<'_, AppState>) -> Result<u32> {
    setup::check(&state.db).await
}

#[tauri::command]
pub fn remove_message_receiver(state: State<'_, AppState>) -> Result<()> {
    setup::remove(&state.db)
}
