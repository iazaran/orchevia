//! The list of business apps and what a step can do in each. It is data:
//! `src/lib/business-apps.json`, which `src/lib/business-apps.ts` reads too.
//! How the texts and rules in it work stands in `docs/business-apps.md`.

use crate::web_request::Method;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::OnceLock;

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Catalog {
    /// The day on which the documentation of the apps was read.
    pub checked: String,
    /// What the results of all apps are called, in the order that people see.
    pub values: Vec<Named>,
    pub apps: Vec<App>,
}

/// One value that an action gives to the steps after it.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Named {
    pub name: String,
    pub label: String,
    #[serde(default, rename = "type")]
    pub kind: Kind,
    pub example: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct App {
    pub id: String,
    pub name: String,
    pub about: String,
    pub words: String,
    pub docs: String,
    pub sign_in: SignIn,
    /// What a connection needs besides its key.
    #[serde(default)]
    pub settings: Vec<Field>,
    /// The start of every address.
    pub base: String,
    /// Where the key may go. Empty: only to the address in the settings.
    #[serde(default)]
    pub hosts: Vec<String>,
    #[serde(default)]
    pub wire: Option<Wire>,
    #[serde(default)]
    pub headers: BTreeMap<String, Value>,
    /// The shortest time between two requests, in milliseconds.
    #[serde(default)]
    pub pace: u64,
    /// Where an error says what is wrong.
    pub says: Vec<String>,
    /// How the app tells which company the key opens.
    #[serde(default)]
    pub who: Option<Who>,
    #[serde(default)]
    pub pages: Option<Pages>,
    /// All its actions. One action can say it for itself.
    #[serde(default)]
    pub tested: Option<Tested>,
    pub actions: Vec<Deed>,
}

/// Somebody used it with a real account and looked at the result there. Absent:
/// it is made from the documentation, and the interface says so.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Tested {
    /// The day, such as 2027-02-01.
    pub on: String,
    /// The kind of account, such as “a free trial”.
    pub account: String,
}

/// An app that takes the same requests in more than one form.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Wire {
    /// Since version 19 one address for each method, before that JSON-RPC.
    Odoo,
    /// A service with messages. Its requests are in `chats/services`.
    Chat,
    /// The conversations that Orchevia keeps itself, from all those services.
    Chats,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SignInKind {
    Bearer,
    /// The key alone in a header of its own.
    Header,
    Basic,
    /// The Microsoft account that is connected for mail too.
    Microsoft,
    Sage,
    /// Nothing to connect: it is a part of Orchevia.
    None,
}

/// A second secret that a connection can have.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Second {
    pub label: String,
    /// What it is good for. The connection works without it.
    pub help: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SignIn {
    pub kind: SignInKind,
    #[serde(default)]
    pub header: String,
    /// The user in front of the key.
    #[serde(default)]
    pub user: String,
    pub key_label: String,
    /// Where the person finds the key.
    pub steps: Vec<String>,
    #[serde(default)]
    pub second: Option<Second>,
    #[serde(default)]
    pub link: String,
    #[serde(default)]
    pub note: String,
    /// What Microsoft calls the permissions that a step needs.
    #[serde(default)]
    pub scopes: Vec<String>,
    /// The same in plain words.
    #[serde(default)]
    pub allows: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    #[default]
    Text,
    /// More than one line.
    Long,
    Email,
    Amount,
    /// A number that can have decimals, such as 1.5 hours.
    Number,
    Percent,
    Whole,
    Date,
    /// A day with a time.
    Time,
    YesNo,
    Choice,
    Country,
    Currency,
    /// A list of rows with the same columns, such as the lines of an invoice.
    Lines,
    /// Values with names that only the person knows.
    Pairs,
    /// A file on this computer that is read.
    File,
    /// A folder on this computer that gets a file.
    Folder,
    /// The host of an app that has an address of its own.
    Host,
    /// The address of a SharePoint site.
    Site,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Field {
    pub name: String,
    pub label: String,
    #[serde(default)]
    pub help: String,
    #[serde(default, rename = "type")]
    pub kind: Kind,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub default: String,
    #[serde(default)]
    pub example: String,
    /// A host has to be under this one.
    #[serde(default)]
    pub under: String,
    #[serde(default)]
    pub finds: Option<Finds>,
    #[serde(default)]
    pub choices: Vec<Choice>,
    #[serde(default)]
    pub columns: Vec<Field>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Choice {
    pub value: String,
    pub label: String,
    /// Other ways in which a list can write it.
    #[serde(default)]
    pub also: Vec<String>,
}

/// The app wants the number of a thing, and people know its name.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Finds {
    /// The action that lists such things.
    pub with: String,
    /// Its field for the name. Empty: it lists all.
    pub by: String,
    pub ids: Ids,
    /// Other values of the thing that tell it apart, such as its number.
    #[serde(default)]
    pub also: Vec<String>,
}

/// What a number of the app looks like, so that a name is never taken for one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Ids {
    Number,
    Uuid,
    /// 32 digits and letters up to `f`, with or without dashes.
    Hex,
    /// `GB_STANDARD`
    Code,
    /// Longer than any name.
    Long,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    #[serde(default)]
    pub method: Method,
    pub path: Value,
    #[serde(default)]
    pub query: BTreeMap<String, Value>,
    #[serde(default)]
    pub headers: BTreeMap<String, Value>,
    #[serde(default)]
    pub body: Option<Value>,
    #[serde(default)]
    pub form: Option<BTreeMap<String, Value>>,
    /// The field whose file is the body.
    #[serde(default)]
    pub file: String,
    /// The parts of the body that older versions of Odoo take in this order.
    #[serde(default)]
    pub positional: Vec<String>,
}

/// A request that has to come before, for a value that the next one needs.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct First {
    pub name: String,
    pub request: Request,
    pub take: String,
    /// What to say when the value is not there.
    #[serde(default)]
    pub none: String,
}

/// One place in an answer, or several of which the first that is there counts.
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum At {
    One(String),
    Any(Vec<String>),
}

impl Default for At {
    fn default() -> Self {
        Self::Any(Vec::new())
    }
}

impl At {
    pub fn all(&self) -> &[String] {
        match self {
            Self::One(one) => std::slice::from_ref(one),
            Self::Any(all) => all,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Who {
    #[serde(default)]
    pub first: Vec<First>,
    pub request: Request,
    /// The key opens several companies, and the person chooses one.
    #[serde(default)]
    pub list: Option<String>,
    pub id: At,
    pub name: At,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PagesBy {
    /// The answer names the next page.
    Cursor,
    Page,
    Offset,
    /// The next page starts after the last thing of this one.
    After,
    /// The answer has the whole address of the next page.
    Link,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Pages {
    pub by: PagesBy,
    #[serde(default)]
    pub send: String,
    /// Where the answer has what comes next.
    #[serde(default)]
    pub next: String,
    /// Where the answer says that there is more.
    #[serde(default)]
    pub more: String,
    /// Where the answer says that this is the last page.
    #[serde(default)]
    pub last: String,
    #[serde(default)]
    pub field: String,
    #[serde(default)]
    pub from: u64,
    #[serde(default)]
    pub size: String,
    #[serde(default)]
    pub most: u64,
    #[serde(default, rename = "in")]
    pub place: String,
}

/// The rows name a thing only by its number, and another list has the rest.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Also {
    /// Where a row has the thing. Its `id` is the number.
    pub at: String,
    /// The hidden action that lists such things by their `{ids}`.
    pub with: String,
    /// What to say when the key may not read them.
    pub none: String,
}

/// Leaves out what the app itself cannot leave out.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Keep {
    pub path: At,
    #[serde(default)]
    pub is: Option<Value>,
    #[serde(default)]
    pub not: Option<Value>,
    #[serde(default)]
    pub has: Option<Value>,
    #[serde(default)]
    pub before: Option<Value>,
    #[serde(default)]
    pub above: Option<f64>,
    #[serde(default, rename = "if")]
    pub only_if: String,
    #[serde(default)]
    pub unless: String,
}

/// A table whose rows have no names of their own.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rows {
    pub columns: String,
    pub cells: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileFrom {
    /// The answer is the file.
    Answer,
    Base64,
    /// The answer has an address where the file waits for a short time.
    Link,
    /// The app sends the request on to such an address.
    Moved,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FileUse {
    pub save: FileFrom,
    #[serde(default)]
    pub at: At,
    /// Places in the answer or values that make a name.
    pub name: Vec<String>,
    /// The end of the name when it has none.
    #[serde(default)]
    pub end: String,
    pub none: String,
}

/// What the app should have made of it.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Expect {
    pub path: String,
    pub is: String,
    pub says: String,
}

/// What helps after the answer to a change got lost.
#[derive(Debug, Deserialize)]
#[serde(tag = "by", rename_all = "camelCase", deny_unknown_fields)]
pub enum Again {
    /// The app knows the request again by this and does it once.
    Key {
        headers: BTreeMap<String, String>,
        hours: i64,
    },
    /// Look for the thing.
    Find {
        request: Box<Request>,
        /// Absent when the answer is the thing itself.
        #[serde(default)]
        list: Option<String>,
        id: String,
        #[serde(default)]
        link: String,
        #[serde(rename = "where")]
        is: BTreeMap<String, Value>,
        /// Where the thing says since when it is there.
        #[serde(default)]
        created: String,
        /// What is not found is not there.
        #[serde(default)]
        sure: bool,
    },
    /// The same once more changes nothing.
    Same {},
    /// Only the person can tell.
    Ask {
        /// Where to look.
        #[serde(rename = "where")]
        place: String,
    },
}

/// Something that a step can do in an app.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Deed {
    pub id: String,
    pub name: String,
    pub help: String,
    pub words: String,
    /// It changes nothing in the app.
    #[serde(default)]
    pub reads: bool,
    /// Only for the fields of other actions.
    #[serde(default)]
    pub hidden: bool,
    /// Not with a personal Microsoft account.
    #[serde(default)]
    pub work: bool,
    /// What the person has to know before it is done.
    #[serde(default)]
    pub careful: String,
    pub fields: Vec<Field>,
    /// At least one of these fields is needed.
    #[serde(default)]
    pub one_of: Vec<String>,
    #[serde(default)]
    pub first: Vec<First>,
    /// Empty for messages: their requests are in `chats/services`.
    #[serde(default)]
    pub request: Request,
    #[serde(default)]
    pub pages: Option<Pages>,
    /// Where the list is in the answer. Absent: the answer is one thing.
    #[serde(default)]
    pub list: Option<String>,
    #[serde(default)]
    pub rows: Option<Rows>,
    #[serde(default)]
    pub keep: Vec<Keep>,
    #[serde(default)]
    pub also: Option<Also>,
    #[serde(default)]
    pub file: Option<FileUse>,
    pub results: BTreeMap<String, At>,
    #[serde(default)]
    pub expect: Option<Expect>,
    #[serde(default)]
    pub again: Option<Again>,
    #[serde(default)]
    pub note: String,
    /// What the key must be allowed to do.
    pub needs: String,
    #[serde(default)]
    pub docs: String,
    /// Tried with a real account, when not the whole app was.
    #[serde(default)]
    pub tested: Option<Tested>,
}

pub fn catalog() -> &'static Catalog {
    static CATALOG: OnceLock<Catalog> = OnceLock::new();
    CATALOG.get_or_init(|| {
        // Checked by a test. Without the list, no app is known.
        serde_json::from_str(include_str!("../../../../src/lib/business-apps.json"))
            .unwrap_or_default()
    })
}

pub fn app(id: &str) -> Option<&'static App> {
    catalog().apps.iter().find(|app| app.id == id.trim())
}

/// The name under which the connections of all apps of Microsoft are kept.
pub const MICROSOFT: &str = "microsoft";

impl App {
    pub fn action(&self, id: &str) -> Option<&Deed> {
        self.actions.iter().find(|action| action.id == id.trim())
    }

    /// It is a part of Orchevia, so there is nothing to connect.
    pub fn is_own(&self) -> bool {
        self.wire == Some(Wire::Chats)
    }

    /// It brings and takes messages.
    pub fn has_messages(&self) -> bool {
        self.wire == Some(Wire::Chat)
    }

    /// Apps with the same sign-in share their connections.
    pub fn family(&self) -> &str {
        match self.sign_in.kind {
            SignInKind::Microsoft => MICROSOFT,
            _ => &self.id,
        }
    }
}

impl Deed {
    /// It puts a file on this computer.
    pub fn saves(&self) -> bool {
        self.file.is_some()
    }

    pub fn field(&self, name: &str) -> Option<&Field> {
        self.fields.iter().find(|field| field.name == name)
    }

    /// What later steps can use by name, in the order of the list.
    pub fn gives(&self) -> Vec<&'static Named> {
        let given = |named: &&Named| {
            self.results.contains_key(&named.name) || (self.saves() && named.name == "file")
        };
        catalog().values.iter().filter(given).collect()
    }
}
