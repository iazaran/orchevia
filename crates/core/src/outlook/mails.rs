//! Folders and mails of a connected mailbox. Everything here only reads, and a
//! mail stays unread.

use super::*;
use crate::mailbox::{Head as MailHead, Mail};

const PAGE: usize = 100;
const MAX_FOLDERS: usize = 300;
/// Folders in folders in folders.
const MAX_DEPTH: usize = 4;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    /// Empty for the inbox, like in [`crate::mailbox::Mailbox`].
    pub id: String,
    /// With the folders that it is in: `Inbox / Orders`.
    pub name: String,
}

/// The folders of a mailbox, the inbox first.
pub async fn folders(db: &SqliteDb, account: &str) -> Result<Vec<Folder>, String> {
    let mailbox = Mailbox::open(db, account)?;
    let inbox = mailbox
        .get("/me/mailFolders/inbox?$select=id", STEADY_IDS)
        .await?
        .and_then(|folder| id_in(&folder, "id"))
        .ok_or("This account has no mailbox at Microsoft.")?;
    let mut found = Vec::new();
    // The path to ask for, the name so far and how deep it is.
    let mut open = vec![("/me/mailFolders".to_string(), String::new(), 1)];
    while let Some((path, above, depth)) = open.pop() {
        let mut next = Some(format!(
            "{path}?$top={PAGE}&$select=id,displayName,childFolderCount"
        ));
        while let Some(page) = next.take() {
            let Some(page) = mailbox.get(&page, STEADY_IDS).await? else {
                break;
            };
            for folder in page["value"].as_array().into_iter().flatten() {
                let Some(id) = id_in(folder, "id") else {
                    continue;
                };
                let name =
                    crate::watch::plain_line(folder["displayName"].as_str().unwrap_or(""), 80);
                let name = if above.is_empty() {
                    name
                } else {
                    format!("{above} / {name}")
                };
                if folder["childFolderCount"].as_u64().unwrap_or(0) > 0 && depth < MAX_DEPTH {
                    let path = format!(
                        "/me/mailFolders/{}/childFolders",
                        crate::web_request::percent(&id)
                    );
                    open.push((path, name.clone(), depth + 1));
                }
                found.push(Folder {
                    id: if id == inbox { String::new() } else { id },
                    name,
                });
            }
            if found.len() >= MAX_FOLDERS {
                open.clear();
                break;
            }
            next = page["@odata.nextLink"].as_str().map(str::to_string);
        }
    }
    found.sort_by_key(|folder| (!folder.id.is_empty(), folder.name.to_lowercase()));
    Ok(found)
}

/// What a list shows of a mail.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct Head {
    pub id: String,
    pub thread: String,
    /// When it arrived, as Microsoft writes it: `2026-12-24T10:00:00Z`.
    pub at: String,
    pub from: String,
    pub address: String,
    pub subject: String,
    /// Files hang on it. A watcher does not keep that.
    #[serde(skip)]
    pub attached: bool,
}

const HEAD: &str = "id,conversationId,receivedDateTime,from,sender,subject,isDraft,hasAttachments";

/// `Ada Lovelace (ada@example.com)` and the address alone.
fn sender(mail: &Value) -> (String, String) {
    let one = [&mail["from"], &mail["sender"]]
        .into_iter()
        .map(|field| &field["emailAddress"])
        .find(|one| one.is_object());
    let text = |name: &str| {
        let text = one.and_then(|one| one[name].as_str()).unwrap_or("");
        text.trim().to_string()
    };
    let (name, address) = (text("name"), text("address"));
    if name.is_empty() || name == address {
        (address.clone(), address)
    } else {
        (format!("{name} ({address})"), address)
    }
}

/// `None` for a draft and for something that is no mail.
fn head(mail: &Value) -> Option<Head> {
    if mail["isDraft"] == true {
        return None;
    }
    let at = mail["receivedDateTime"].as_str()?;
    at.parse::<DateTime<Utc>>().ok()?;
    let (from, address) = sender(mail);
    // Many of them are kept while they wait for their run.
    let short = |text: &str| text.chars().take(300).collect::<String>();
    Some(Head {
        id: id_in(mail, "id")?,
        thread: id_in(mail, "conversationId")?,
        at: at.to_string(),
        from: short(&from),
        address: short(&address),
        subject: short(mail["subject"].as_str().unwrap_or("")),
        attached: mail["hasAttachments"] == true,
    })
}

fn folder_path(folder: &str) -> String {
    let folder = if folder.is_empty() { "inbox" } else { folder };
    format!(
        "/me/mailFolders/{}/messages",
        crate::web_request::percent(folder)
    )
}

/// The newest mails of a folder and their words, for a step that compares a
/// text with them.
pub(crate) struct Reading<'a> {
    mailbox: Mailbox<'a>,
    folder: String,
}

impl<'a> Reading<'a> {
    pub fn open(db: &'a SqliteDb, chosen: &crate::mailbox::Mailbox) -> Result<Self, String> {
        Ok(Self {
            mailbox: Mailbox::open(db, chosen.account.trim())?,
            folder: chosen.folder.trim().to_string(),
        })
    }

    /// Newest first, each with its id.
    pub async fn heads(&self, wanted: usize) -> Result<Vec<(String, MailHead)>, String> {
        let found = newest(&self.mailbox, &self.folder, wanted).await?;
        let plain = |head: Head| MailHead {
            uid: 0,
            from: head.from,
            address: head.address,
            subject: head.subject,
            at: head.at,
        };
        let one = |head: Head| (head.id.clone(), plain(head));
        Ok(found.heads.into_iter().map(one).collect())
    }

    pub async fn mail(&self, id: &str) -> Result<Option<Mail>, String> {
        Ok(read(&self.mailbox, id, false).await?)
    }
}

const NO_FOLDER: &str = "The folder of this mailbox is gone. Choose another one in the automation.";

pub(super) struct Page {
    pub heads: Vec<Head>,
    /// When the last one of the page arrived, a draft too.
    pub last: Option<String>,
    /// The address of the next page.
    pub next: Option<String>,
}

fn page(value: &Value) -> Page {
    let mails = value["value"].as_array().map_or(&[][..], Vec::as_slice);
    Page {
        heads: mails.iter().filter_map(head).collect(),
        last: (mails.last())
            .and_then(|mail| mail["receivedDateTime"].as_str())
            .map(str::to_string),
        next: value["@odata.nextLink"].as_str().map(str::to_string),
    }
}

/// The newest mails, newest first.
pub(super) async fn newest(
    mailbox: &Mailbox<'_>,
    folder: &str,
    wanted: usize,
) -> Result<Page, Problem> {
    let path = format!(
        "{}?$top={wanted}&$orderby=receivedDateTime%20desc&$select={HEAD}",
        folder_path(folder)
    );
    let found = mailbox.get(&path, STEADY_IDS).await?;
    found.as_ref().map(page).ok_or_else(|| here(NO_FOLDER))
}

/// One page of the mails that arrived at `floor` or later, oldest first.
pub(super) async fn since(
    mailbox: &Mailbox<'_>,
    folder: &str,
    floor: &str,
    next: Option<&str>,
) -> Result<Page, Problem> {
    let first = format!(
        "{}?$top={PAGE}&$filter=receivedDateTime%20ge%20{}&$orderby=receivedDateTime%20asc&$select={HEAD}",
        folder_path(folder),
        crate::web_request::percent(floor)
    );
    let found = mailbox.get(next.unwrap_or(&first), STEADY_IDS).await?;
    found.as_ref().map(page).ok_or_else(|| here(NO_FOLDER))
}

fn mail_path(id: &str) -> Result<String, Problem> {
    if !is_id(id) {
        return Err(here(
            "This is not a mail of Outlook. Use the value “Mail in Outlook” of an automation that waits for new mails.",
        ));
    }
    Ok(format!("/me/messages/{}", crate::web_request::percent(id)))
}

/// One mail as `fields` say. `None` when it is not there any more.
pub(super) async fn one(
    mailbox: &Mailbox<'_>,
    id: &str,
    fields: &str,
) -> Result<Option<Value>, Problem> {
    let path = format!("{}?$select={fields}", mail_path(id)?);
    mailbox.get(&path, AS_TEXT).await
}

/// The words of a mail or a draft, without anything that only a browser reads.
pub(super) fn words(mail: &Value) -> String {
    let body = &mail["body"];
    let text = body["content"].as_str().unwrap_or("");
    let html = body["contentType"]
        .as_str()
        .is_some_and(|kind| kind.eq_ignore_ascii_case("html"));
    let text = if html {
        crate::web_text::page(text, None)
    } else {
        text.replace("\r\n", "\n")
    };
    text.trim().to_string()
}

/// A whole mail, with its files when somebody wants them.
pub(super) async fn read(
    mailbox: &Mailbox<'_>,
    id: &str,
    files: bool,
) -> Result<Option<Mail>, Problem> {
    let fields = "id,from,sender,subject,body";
    let Some(value) = one(mailbox, id, fields).await? else {
        return Ok(None);
    };
    let (from, address) = sender(&value);
    let mut mail = Mail {
        from,
        address,
        subject: value["subject"].as_str().unwrap_or("").trim().to_string(),
        text: words(&value),
        ..Mail::default()
    };
    // `hasAttachments` says no when all files stand between the words, such as
    // the photos of a phone.
    if files {
        attached(mailbox, id, &mut mail).await?;
    }
    Ok(Some(mail))
}

/// Whether the page of a mail shows this file, as it does with a logo. `shown`
/// is what the page shows, once it is known.
async fn is_shown(
    mailbox: &Mailbox<'_>,
    id: &str,
    file: &Value,
    left: usize,
    shown: &mut Option<Vec<String>>,
) -> Result<bool, Problem> {
    let kind = file["contentType"].as_str().unwrap_or("");
    let small = |size: u64| usize::try_from(size).is_ok_and(|size| size <= left);
    if file["isInline"] != true
        || !kind.to_ascii_lowercase().starts_with("image/")
        || !file["size"].as_u64().is_none_or(small)
    {
        return Ok(false);
    }
    let path = mail_path(id)?;
    let shown = match shown {
        Some(shown) => shown,
        None => {
            let page = format!("{path}?$select=body");
            let page = mailbox.get(&page, STEADY_IDS).await?.unwrap_or_default();
            let html = page["body"]["content"].as_str().unwrap_or("");
            shown.insert(crate::mailbox::shown(html))
        }
    };
    let Some(file) = id_in(file, "id").filter(|_| !shown.is_empty()) else {
        return Ok(false);
    };
    // Only the file itself says by which name the page shows it.
    let path = format!("{path}/attachments/{}", crate::web_request::percent(&file));
    match mailbox.bytes(&path, left / 3 * 4 + MAX_JSON).await {
        Ok(Some(bytes)) => {
            let file: Value = serde_json::from_slice(&bytes)
                .map_err(|_| here("Microsoft's answer cannot be read."))?;
            let name = file["contentId"].as_str().unwrap_or("");
            Ok(crate::mailbox::shows(shown, name))
        }
        Ok(None) => Ok(false),
        // The next request says so, and then the file is named.
        Err(_) if mailbox.never() => Ok(false),
        Err(problem) => Err(problem),
    }
}

async fn attached(mailbox: &Mailbox<'_>, id: &str, mail: &mut Mail) -> Result<(), Problem> {
    let path = format!("{}/attachments", mail_path(id)?);
    let list = format!("{path}?$select=id,name,contentType,size,isInline");
    let Some(list) = mailbox.get(&list, STEADY_IDS).await? else {
        return Ok(());
    };
    let mut left = crate::mailbox::MAX_MAIL;
    let mut shown = None;
    for file in list["value"].as_array().into_iter().flatten() {
        // Logos and pictures that the text shows belong to it.
        if is_shown(mailbox, id, file, left, &mut shown).await? {
            continue;
        }
        let kind = file["@odata.type"].as_str().unwrap_or("");
        let mut name = file["name"].as_str().unwrap_or("").to_string();
        if kind.ends_with("itemAttachment") {
            name.push_str(".eml");
        }
        let name = match crate::mailbox::takes(&name, mail.files.len()) {
            Ok(name) => name,
            Err(problem) => {
                mail.left_out.push(problem);
                continue;
            }
        };
        if kind.ends_with("referenceAttachment") {
            mail.left_out
                .push(format!("{name} (it is only a link to a file elsewhere)"));
            continue;
        }
        let size = file["size"]
            .as_u64()
            .and_then(|size| usize::try_from(size).ok());
        let Some(file) = id_in(file, "id").filter(|_| size.is_none_or(|size| size <= left)) else {
            mail.left_out.push(format!("{name} (it is too large)"));
            continue;
        };
        let path = format!("{path}/{}/$value", crate::web_request::percent(&file));
        // The size is not exact, and a mail that is a bit too long must not
        // stop here each time.
        match mailbox.bytes(&path, left + MAX_JSON).await {
            Ok(Some(bytes)) => {
                left = left.saturating_sub(bytes.len());
                mail.files.push((name, bytes));
            }
            // Somebody deleted the mail meanwhile.
            Ok(None) => {}
            // It would hold up all mails after it.
            Err(_) if mailbox.never() => {
                mail.left_out
                    .push(format!("{name} (Microsoft does not give it out)"));
            }
            Err(problem) => return Err(problem),
        }
    }
    Ok(())
}
