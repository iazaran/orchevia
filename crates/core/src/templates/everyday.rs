//! Templates for everyday work that start by themselves (v1.2.0): news, mail,
//! invoices, pages, documents and a website. Each one asks only for what it
//! cannot know, and says at which time or event it starts.

use super::*;
use crate::data::{DataChange, DataOp, FieldPick};
use crate::fact_check::{FactCheck, FactSource, SourceFrom};
use crate::file_step::{FileAction, FileWork};
use crate::records::{FieldType, RecordField, RecordWork};
use crate::web_request::{Keep, WebRequest};
use crate::workflow::{ConditionClause, ConditionLogic, ConditionOp, RetryPolicy, WorkflowInput};

/// The word of an AI step for "this is not worth a message".
pub(super) const NOTHING: &str = "NOTHING";

pub(super) fn all() -> Vec<Template> {
    vec![
        morning_news(),
        mail_replies(),
        mail_invoices(),
        page_watch(),
        entry_notes(),
        article_posts(),
        guest_welcome(),
        folder_table(),
        website_check(),
        invoice_check(),
        new_files(),
        new_headlines(),
    ]
}

pub(super) fn starts_with(template: Template, start: TemplateStart) -> Template {
    Template {
        start: Some(start),
        ..template
    }
}

pub(super) fn event(kind: WatcherKind) -> TemplateStart {
    TemplateStart::Event {
        kind,
        words: None,
        pattern: None,
        folder: false,
    }
}

/// An AI step that answers with a text and touches nothing.
pub(super) fn answer(id: &str, y: f64, label: &str, role: &str, prompt: &str) -> Node {
    node(
        id,
        NodeKind::Agent,
        MAIN,
        y,
        label,
        NodeConfig {
            agent_role: Some(role.into()),
            prompt: Some(prompt.into()),
            ..NodeConfig::default()
        },
    )
}

fn read_page(id: &str, y: f64, label: &str, url: &str, keep: Keep) -> Node {
    node(
        id,
        NodeKind::Http,
        MAIN,
        y,
        label,
        NodeConfig {
            http: Some(WebRequest {
                url: url.into(),
                keep,
                ..WebRequest::default()
            }),
            ..NodeConfig::default()
        },
    )
}

pub(super) fn list(id: &str, y: f64, label: &str, source: &str, changes: Vec<DataOp>) -> Node {
    node(
        id,
        NodeKind::Data,
        MAIN,
        y,
        label,
        NodeConfig {
            data: Some(DataChange {
                source: source.into(),
                changes,
                ..DataChange::default()
            }),
            ..NodeConfig::default()
        },
    )
}

pub(super) fn write_file(
    id: &str,
    y: f64,
    label: &str,
    action: FileAction,
    path: &str,
    text: &str,
) -> Node {
    node(
        id,
        NodeKind::File,
        MAIN,
        y,
        label,
        NodeConfig {
            file: Some(FileWork {
                action,
                path: path.into(),
                text: Some(text.into()),
                ..FileWork::default()
            }),
            ..NodeConfig::default()
        },
    )
}

/// Only for the person: these are drafts, invoices and names of guests. The
/// form of the template asks whether it goes somewhere else.
pub(super) fn tell(
    id: &str,
    (x, y): (f64, f64),
    label: &str,
    subject: &str,
    message: &str,
) -> Node {
    node(
        id,
        NodeKind::Message,
        x,
        y,
        label,
        NodeConfig {
            subject: Some(subject.into()),
            message: Some(message.into()),
            send_to: Some("inbox".into()),
            ..NodeConfig::default()
        },
    )
}

pub(super) fn question(
    id: &str,
    y: f64,
    label: &str,
    left: &str,
    op: ConditionOp,
    right: &str,
) -> Node {
    node(
        id,
        NodeKind::Condition,
        MAIN,
        y,
        label,
        NodeConfig {
            condition: Some(ConditionConfig {
                logic: ConditionLogic::And,
                clauses: vec![ConditionClause {
                    left: left.into(),
                    op,
                    right: right.into(),
                    variable: false,
                }],
            }),
            ..NodeConfig::default()
        },
    )
}

/// What a new mail brings. Started by hand, a run asks for it.
pub(super) fn mail_inputs() -> Vec<WorkflowInput> {
    vec![
        input("mailFrom", "From", None),
        input("mailSubject", "Subject", None),
        WorkflowInput {
            multiline: true,
            ..input("mailText", "Mail", None)
        },
    ]
}

/// What came with the mail. By hand, somebody chooses the files.
pub(super) fn mail_files() -> WorkflowInput {
    WorkflowInput {
        kind: Some("files".into()),
        ..input("mailFiles", "Attached files", Some(""))
    }
}

pub(super) const MAIL: &str =
    "From: {{input.mailFrom}}\nSubject: {{input.mailSubject}}\n\n{{input.mailText}}";

/// What a new entry of a site brings.
fn entry_inputs() -> Vec<WorkflowInput> {
    vec![
        input("entryTitle", "Title", None),
        input("entryUrl", "Address", None),
        WorkflowInput {
            multiline: true,
            ..input("entryText", "Short text", Some(""))
        },
    ]
}

const ENTRY: &str = "Title: {{input.entryTitle}}\nAddress: {{input.entryUrl}}\nShort text: {{input.entryText}}\n\nThe page:\n{{node.page.output}}";

fn morning_news() -> Template {
    let nodes = vec![
        start(),
        read_page(
            "entries",
            row(1),
            "Get the newest entries",
            "{{input.site}}",
            Keep::Entries,
        ),
        list(
            "fresh",
            row(2),
            "Only what is new",
            "{{node.entries.output}}",
            vec![
                DataOp::New {
                    field: String::new(),
                },
                DataOp::First { count: 20 },
                DataOp::Fields {
                    fields: ["title", "link", "summary"]
                        .map(|name| FieldPick {
                            from: name.into(),
                            to: String::new(),
                        })
                        .into(),
                },
            ],
        ),
        question(
            "any",
            row(3),
            "Anything new?",
            "node.fresh.output",
            ConditionOp::NotEquals,
            "[]",
        ),
        answer(
            "brief",
            row(4),
            "Write the brief",
            "writer",
            "Write a news brief for a person who has two minutes. What matters to them: {{input.focus}}. Choose at most five entries from the list below, the most important one first. For each one write what happened and why it matters in one or two sentences, then its link. Use only what the list says. End with one line that says how many other entries there were.\n\n{{node.fresh.output}}",
        ),
        tell(
            "tell",
            (MAIN, row(5)),
            "Send it to me",
            "Your news brief",
            "{{node.brief.output}}",
        ),
        end(row(6)),
    ];
    starts_with(
        template(
            "morning-news",
            "Morning News Brief",
            "everyday",
            "Every weekday morning you get the news that matters to you from one site, blog or channel, in two minutes of reading. It tells you each thing once, and says nothing when there is nothing new.",
            vec![
                described("site", "News site, blog or channel", None, "Its normal address, for example https://www.example.com. Orchevia finds the newest entries by itself."),
                described("focus", "What matters to you", Some("everything important"), "For example: travel in Europe, tools for small shops, football."),
            ],
            nodes,
            edges(&[
                ("start", "entries", None),
                ("entries", "fresh", None),
                ("fresh", "any", None),
                ("any", "brief", Some("true")),
                ("any", "end", Some("false")),
                ("brief", "tell", None),
                ("tell", "end", None),
            ]),
        ),
        TemplateStart::Time {
            at: ScheduleKind::Cron {
                expr: "0 8 * * 1,2,3,4,5".into(),
            },
        },
    )
}

fn mail_replies() -> Template {
    let mut inputs = mail_inputs();
    inputs.push(long_text(
        "about",
        "What your answers should know",
        Some(""),
        "Who you are, opening hours, prices, how you sign. For example: We are a small hotel in Porto. Check-in is from 3 pm. I sign with Ana.",
    ));
    inputs.push(WorkflowInput {
        kind: Some("folder".into()),
        ..described(
            "files",
            "Folder with your bookings or orders",
            Some(""),
            "Optional. The files in it that name the customer are used for the draft and to check it.",
        )
    });
    let from_outlook = "Orchevia fills this in for a mail in Outlook. Leave it empty.";
    inputs.push(described(
        "mailId",
        "Mail in Outlook",
        Some(""),
        from_outlook,
    ));
    inputs.push(described(
        "mailAccount",
        "Mailbox in Outlook",
        Some(""),
        from_outlook,
    ));
    let nodes = vec![
        start(),
        answer(
            "sort",
            row(1),
            "How urgent is it?",
            "fastReview",
            &format!("Read this mail and answer with one word only: URGENT when a person waits for help today, REPLY when it needs an answer later, or {NOTHING} when it needs no answer, such as a newsletter, a receipt or an automatic mail.\n\n{MAIL}"),
        ),
        question(
            "needs",
            row(2),
            "Does it need an answer?",
            "node.sort.output",
            ConditionOp::NotContains,
            NOTHING,
        ),
        question(
            "urgent",
            row(3),
            "Is it urgent?",
            "node.sort.output",
            ConditionOp::Contains,
            "URGENT",
        ),
        tell(
            "ring",
            (RIGHT, row(4)),
            "Tell me at once",
            "Urgent: {{input.mailSubject}}",
            "{{input.mailFrom}} waits for an answer. A draft is on its way.",
        ),
        answer(
            "draft",
            row(5),
            "Write a draft",
            "writer",
            &format!("Write a reply to the mail below, in the language of the mail: friendly, clear and as short as possible. Answer every question in it. Use only these facts about us, and never invent a price, a date or a promise: {{{{input.about}}}}\nWhen a folder is named here, read the files in it that name this person, and use their facts too: {{{{input.files}}}}\nWhere a fact is missing, write [please check: ...] in its place. Answer with the reply alone.\n\n{MAIL}"),
        ),
        list(
            "check",
            row(6),
            "Check the facts in it",
            "{{node.draft.output}}",
            vec![DataOp::Check(FactCheck {
                about: "{{input.mailFrom}}".into(),
                sources: vec![
                    FactSource {
                        name: "What your answers should know".into(),
                        text: "{{input.about}}".into(),
                        ..FactSource::default()
                    },
                    FactSource {
                        name: "Your bookings or orders".into(),
                        from: SourceFrom::Folder,
                        text: "{{input.files}}".into(),
                        ..FactSource::default()
                    },
                    FactSource {
                        name: "The mail".into(),
                        text: "{{input.mailText}}".into(),
                        theirs: true,
                        ..FactSource::default()
                    },
                ],
                ..FactCheck::default()
            })],
        ),
        question(
            "clear",
            row(7),
            "Does all of it have a source?",
            "node.check.output",
            ConditionOp::VerdictIs,
            "PASS",
        ),
        tell(
            "look",
            (LEFT, row(8)),
            "Show me what to check",
            "Check this draft first: {{input.mailSubject}}",
            "To: {{input.mailFrom}}\n\n{{node.draft.output}}\n\n---\n\n{{node.check.report}}",
        ),
        question(
            "outlook",
            row(8),
            "Did it come from Outlook?",
            "input.mailId",
            ConditionOp::NotEquals,
            "",
        ),
        node(
            "into",
            NodeKind::Message,
            RIGHT,
            row(9),
            "Put the draft into Outlook",
            NodeConfig {
                message: Some("{{node.draft.output}}".into()),
                draft: Some(crate::outlook::ReplyDraft {
                    account: "{{input.mailAccount}}".into(),
                    reply_to: "{{input.mailId}}".into(),
                    all: false,
                }),
                ..NodeConfig::default()
            },
        ),
        tell(
            "ready",
            (RIGHT, row(10)),
            "Say that it waits there",
            "Draft in Outlook: {{input.mailSubject}}",
            "It waits in the conversation with {{input.mailFrom}}. Read it, then send it yourself.\n\n{{node.draft.output}}",
        ),
        tell(
            "tell",
            (MAIN, row(9)),
            "Send me the draft",
            "Draft for: {{input.mailSubject}}",
            "To: {{input.mailFrom}}\n\n{{node.draft.output}}",
        ),
        end(row(11)),
    ];
    starts_with(
        template(
            "mail-replies",
            "A Draft Reply for Every Mail",
            "everyday",
            "Each new mail that needs an answer gets a draft in your words, in Outlook right in the conversation, elsewhere ready to copy. Prices, dates and promises in it are compared with your own facts, and you see what has no source. You hear about urgent ones first, and newsletters stay quiet. Nothing is ever sent for you.",
            inputs,
            nodes,
            edges(&[
                ("start", "sort", None),
                ("sort", "needs", None),
                ("needs", "urgent", Some("true")),
                ("needs", "end", Some("false")),
                ("urgent", "ring", Some("true")),
                ("urgent", "draft", Some("false")),
                ("ring", "draft", None),
                ("draft", "check", None),
                ("check", "clear", None),
                ("clear", "outlook", Some("true")),
                ("clear", "look", Some("false")),
                ("look", "end", None),
                ("outlook", "into", Some("true")),
                ("outlook", "tell", Some("false")),
                ("into", "ready", None),
                ("ready", "end", None),
                ("tell", "end", None),
            ]),
        ),
        event(WatcherKind::NewMail),
    )
}

fn mail_invoices() -> Template {
    let mut inputs = mail_inputs();
    inputs.push(mail_files());
    let mut facts = answer(
        "facts",
        row(1),
        "Read the invoice",
        "analyst",
        &format!("Find the invoices and receipts in the mail below and in its attached files, and take out their facts. {READ_ANY_DOCUMENT} Look at a picture with your file reading tool. Answer only with JSON: a list with one object for each invoice and the fields \"date\", \"supplier\" (who sends the invoice), \"number\", \"amount\" (the total to pay, exactly as it is written there, such as 1.250,50), \"currency\" (as EUR or USD), \"due\" and \"file\" (the name of its file). Write a day as 2026-01-31, but copy it exactly as it is when it can mean two days, such as 03/04/2026. Leave a field empty when nothing says it, and never guess. Answer [] when there is no invoice.\n\n{MAIL}\n\nAttached files: {{{{input.mailFiles}}}}"),
    );
    facts.config.required_tools = DATA_TOOLS.iter().map(|rule| (*rule).to_string()).collect();
    let mut records = write_file(
        "add",
        row(3),
        "Keep it in the table",
        FileAction::Record,
        "Invoices.csv",
        "{{node.facts.output}}",
    );
    if let Some(work) = &mut records.config.file {
        let field = |name: &str, kind: FieldType, required: bool, key: bool| RecordField {
            name: name.into(),
            kind,
            required,
            key,
            ..RecordField::default()
        };
        work.records = Some(RecordWork {
            fields: vec![
                field("Date", FieldType::Date, true, false),
                field("Supplier", FieldType::Text, true, true),
                field("Number", FieldType::Text, true, true),
                field("Amount", FieldType::Amount, true, false),
                field("Currency", FieldType::Currency, true, false),
                field("Due", FieldType::Date, false, false),
                field("File", FieldType::Source, false, false),
            ],
            ..RecordWork::default()
        });
    }
    let nodes = vec![
        start(),
        facts,
        question(
            "found",
            row(2),
            "Is there an invoice?",
            "node.facts.output",
            ConditionOp::Contains,
            "\"supplier\"",
        ),
        records,
        list(
            "line",
            row(4),
            "Put the new ones in lines",
            "{{node.add.output}}",
            vec![
                DataOp::Take {
                    path: "records".into(),
                },
                DataOp::Text {
                    template:
                        "{{item.Supplier}} {{item.Number}}: {{item.Amount}} {{item.Currency}}"
                            .into(),
                    empty: String::new(),
                    local: vec!["Amount".into()],
                },
            ],
        ),
        tell(
            "tell",
            (MAIN, row(5)),
            "Tell me",
            "Invoices from your mail",
            "{{node.add.summary}}\n\n{{node.line.output}}",
        ),
        end(row(6)),
    ];
    starts_with(
        template(
            "mail-invoices",
            "Invoices from Mail into a Table",
            "everyday",
            "Each invoice or receipt that arrives by mail becomes a row in one table: date, supplier, number, amount and due day. The same invoice never gets a second row, and one with a missing or unclear value waits for your look. The attached files are kept in the same folder.",
            inputs,
            nodes,
            edges(&[
                ("start", "facts", None),
                ("facts", "found", None),
                ("found", "add", Some("true")),
                ("found", "end", Some("false")),
                ("add", "line", None),
                ("line", "tell", None),
                ("tell", "end", None),
            ]),
        ),
        TemplateStart::Event {
            kind: WatcherKind::NewMail,
            words: Some("invoice, receipt, bill, rechnung, quittung, kassenbon, zahlungsbeleg, facture, votre reçu, reçu de paiement, factura, recibo, fattura, factuur, kassabon, betaalbewijs".into()),
            pattern: None,
            folder: true,
        },
    )
}

fn page_watch() -> Template {
    let nodes = vec![
        start(),
        answer(
            "judge",
            row(1),
            "Is it what I wait for?",
            "fastReview",
            &format!("A web page changed. A person waits for this: {{{{input.wish}}}}\nDoes the new text below show it? If it does, say in one or two sentences what is new, with its prices, dates and names. If it does not, or if you are not sure, answer with the word {NOTHING} only.\n\nPage: {{{{input.pageUrl}}}}\nNew text:\n{{{{input.pageChanges}}}}"),
        ),
        question(
            "matters",
            row(2),
            "Does it matter?",
            "node.judge.output",
            ConditionOp::NotContains,
            NOTHING,
        ),
        tell(
            "tell",
            (MAIN, row(3)),
            "Tell me",
            "It is there: {{input.wish}}",
            "{{node.judge.output}}\n\n{{input.pageUrl}}",
        ),
        end(row(4)),
    ];
    starts_with(
        template(
            "page-watch",
            "Tell Me When a Page Shows It",
            "everyday",
            "Watch a page for one thing: a lower price, a free room, a new job, an open date. You hear about it only when the page shows what you wait for, not at every small change.",
            vec![
                described("wish", "What do you wait for?", None, "For example: a price below 300 euros, a free room in May, a job in Ghent."),
                input("pageUrl", "Page", None),
                WorkflowInput { multiline: true, ..input("pageChanges", "New text", None) },
            ],
            nodes,
            edges(&[
                ("start", "judge", None),
                ("judge", "matters", None),
                ("matters", "tell", Some("true")),
                ("matters", "end", Some("false")),
                ("tell", "end", None),
            ]),
        ),
        event(WatcherKind::PageChanged),
    )
}

fn entry_notes() -> Template {
    let nodes = vec![
        start(),
        read_page(
            "page",
            row(1),
            "Read it",
            "{{input.entryUrl}}",
            Keep::Text,
        ),
        answer(
            "notes",
            row(2),
            "Write the notes",
            "writer",
            &format!("Write notes about the article, episode or video below for a person who has no time for all of it: what it is about in two sentences, the key points as a short list with the names and numbers, and what one could do with it. Use only what is written below, and say so when it is only a short description. Answer with the notes alone.\n\n{ENTRY}"),
        ),
        write_file(
            "save",
            row(3),
            "Save the notes",
            FileAction::Save,
            "Notes/{{input.entryTitle}}.md",
            "# {{input.entryTitle}}\n\n{{input.entryUrl}}\n\n{{node.notes.output}}",
        ),
        tell(
            "tell",
            (MAIN, row(4)),
            "Send them to me",
            "{{input.entryTitle}}",
            "{{node.notes.output}}\n\n{{input.entryUrl}}",
        ),
        end(row(5)),
    ];
    starts_with(
        template(
            "entry-notes",
            "Notes from Every New Article or Episode",
            "everyday",
            "Follow a blog, a podcast or a channel without reading all of it. Each new entry becomes a page of notes in your folder and a message for you.",
            entry_inputs(),
            nodes,
            edges(&[
                ("start", "page", None),
                ("page", "notes", None),
                // Without the page, its short text is still worth a note.
                ("page", "notes", Some("failure")),
                ("notes", "save", None),
                ("save", "tell", None),
                ("tell", "end", None),
            ]),
        ),
        event(WatcherKind::NewEntry),
    )
}

fn article_posts() -> Template {
    let mut inputs = entry_inputs();
    inputs.push(described(
        "voice",
        "How should the posts sound?",
        Some("friendly and clear"),
        "For example: playful with one emoji, calm and professional.",
    ));
    let nodes = vec![
        start(),
        read_page(
            "page",
            row(1),
            "Read what I published",
            "{{input.entryUrl}}",
            Keep::Text,
        ),
        answer(
            "posts",
            row(2),
            "Write the posts",
            "writer",
            &format!("I published the article, episode or video below. Write posts that make people want to open it. They should sound {{{{input.voice}}}}. Write one post for LinkedIn (at most 120 words), one for X (at most 250 characters), one caption for Instagram with up to five hashtags, and two sentences for a newsletter. Give each one its channel as a heading, and put the address in it. Use only facts from the text and write in its language. Answer with the posts alone.\n\n{ENTRY}"),
        ),
        approval(
            "ask",
            MAIN,
            row(3),
            "Are the posts right?",
            "The posts for “{{input.entryTitle}}” are ready. Keep them?\n\n{{node.posts.output}}",
        ),
        write_file(
            "save",
            row(4),
            "Save the posts",
            FileAction::Save,
            "Posts/{{input.entryTitle}}.md",
            "{{node.posts.output}}",
        ),
        end(row(5)),
    ];
    starts_with(
        template(
            "article-posts",
            "Posts for Every Channel When I Publish",
            "everyday",
            "You publish an article, an episode or a video. Posts for LinkedIn, X, Instagram and your newsletter are then waiting for your yes, and are saved as a file.",
            inputs,
            nodes,
            edges(&[
                ("start", "page", None),
                ("page", "posts", None),
                ("page", "posts", Some("failure")),
                ("posts", "ask", None),
                ("ask", "save", None),
                ("save", "end", None),
            ]),
        ),
        event(WatcherKind::NewEntry),
    )
}

fn guest_welcome() -> Template {
    let mut inputs = mail_inputs();
    inputs.push(long_text(
        "place",
        "About your place",
        None,
        "The address, how to get in, check-in and check-out times, breakfast, parking and your best tips. Every letter uses these facts.",
    ));
    let nodes = vec![
        start(),
        answer(
            "letter",
            row(1),
            "Write the letter",
            "writer",
            &format!("The mail below should be about a booking. Write a welcome letter to the guest, in the guest's language: warm, personal and at most 200 words. Use the name, the days and the number of guests from the mail, and only these facts about the place:\n{{{{input.place}}}}\n\nNever invent a time, a price or a promise. Answer with the letter alone. If the mail is not about a new booking, answer with the word {NOTHING} only.\n\n{MAIL}"),
        ),
        question(
            "booking",
            row(2),
            "Is it a booking?",
            "node.letter.output",
            ConditionOp::NotContains,
            NOTHING,
        ),
        approval(
            "ask",
            MAIN,
            row(3),
            "Is the letter right?",
            "A welcome letter for “{{input.mailSubject}}” is ready. Keep it?\n\n{{node.letter.output}}",
        ),
        write_file(
            "save",
            row(4),
            "Save the letter",
            FileAction::Save,
            "Letters/{{input.mailSubject}}.md",
            "{{node.letter.output}}",
        ),
        end(row(5)),
    ];
    starts_with(
        template(
            "guest-welcome",
            "A Welcome Letter for Every Booking",
            "everyday",
            "For hotels, guest houses and rentals. Each booking that arrives by mail gets a personal welcome letter in the guest's language. You read it first, then it is saved.",
            inputs,
            nodes,
            edges(&[
                ("start", "letter", None),
                ("letter", "booking", None),
                ("booking", "ask", Some("true")),
                ("booking", "end", Some("false")),
                ("ask", "save", None),
                ("save", "end", None),
            ]),
        ),
        TemplateStart::Event {
            kind: WatcherKind::NewMail,
            words: Some("booking, reservation, reservierung, buchung, réservation, reserva, prenotazione, boeking, reservering".into()),
            pattern: None,
            folder: false,
        },
    )
}

fn folder_table() -> Template {
    let mut read = answer(
        "read",
        row(1),
        "Read the document",
        "analyst",
        &format!("Read the file {{{{input.filePath}}}} and take out these facts: {{{{input.columns}}}}. {READ_ANY_DOCUMENT} Look at a picture with your file reading tool. Answer only with JSON: a list with one object for each thing the document is about, with exactly these facts as its fields and the field \"file\" with the name of the file. Leave a field empty when the document does not say it, and never guess. Never change the file."),
    );
    read.config.required_tools = DATA_TOOLS.iter().map(|rule| (*rule).to_string()).collect();
    let nodes = vec![
        start(),
        read,
        write_file(
            "add",
            row(2),
            "Add it to the table",
            FileAction::Add,
            "Table.csv",
            "{{node.read.output}}",
        ),
        end(row(3)),
    ];
    starts_with(
        template(
            "folder-table",
            "A Table from New Documents",
            "everyday",
            "Drop documents or photos of them into a folder: contracts, delivery notes, forms, receipts. Each one becomes a row in one table with the facts you name.",
            vec![
                described("columns", "What should the table hold?", Some("date, name, subject, amount"), "Name the facts with commas between them. They become the columns."),
                input("filePath", "Document", None),
            ],
            nodes,
            edges(&[
                ("start", "read", None),
                ("read", "add", None),
                ("add", "end", None),
            ]),
        ),
        TemplateStart::Event {
            kind: WatcherKind::FolderChanged,
            words: None,
            pattern: Some("*.pdf, *.docx, *.odt, *.txt, *.jpg, *.jpeg, *.png".into()),
            folder: true,
        },
    )
}

/// No AI takes part: an e-invoice says exactly what is in it.
fn invoice_check() -> Template {
    const TABLE: &str = "Invoices.csv";
    let mut check = write_file(
        "check",
        row(1),
        "Check the e-invoices",
        FileAction::Invoice,
        "{{input.filePaths}}",
        "",
    );
    if let Some(work) = &mut check.config.file {
        work.text = None;
        work.invoice = Some(crate::einvoice::InvoiceWork {
            earlier: TABLE.into(),
            ..Default::default()
        });
    }
    let mut records = write_file(
        "keep",
        row(2),
        "Keep them in the table",
        FileAction::Record,
        TABLE,
        "{{node.check.output}}",
    );
    if let Some(work) = &mut records.config.file {
        let field = |name: &str, kind: FieldType, required: bool, key: bool| RecordField {
            name: name.into(),
            kind,
            required,
            key,
            ..RecordField::default()
        };
        work.records = Some(RecordWork {
            fields: vec![
                field("Date", FieldType::Date, true, false),
                field("Kind", FieldType::Text, false, false),
                field("Supplier", FieldType::Text, true, true),
                field("Number", FieldType::Text, true, true),
                field("Amount", FieldType::Amount, true, false),
                field("Currency", FieldType::Currency, true, false),
                field("Due", FieldType::Date, false, false),
                field("Order", FieldType::Text, false, false),
                field("Supplier VAT", FieldType::Text, false, false),
                field("Account", FieldType::Text, false, false),
                field("File", FieldType::Source, false, false),
            ],
            ..RecordWork::default()
        });
    }
    let nodes = vec![
        start(),
        check,
        records,
        tell(
            "tell",
            (MAIN, row(3)),
            "Tell me",
            "New e-invoices",
            "{{node.check.summary}}\nYour table: {{node.keep.summary}}\n\n{{node.check.details}}",
        ),
        end(row(4)),
    ];
    starts_with(
        template(
            "invoice-check",
            "Check E-invoices from a Folder",
            "everyday",
            "Put e-invoices into a folder: XML files, Factur-X and ZUGFeRD. Each one is read exactly and checked: its sums, its VAT, the European rules and whether the supplier has a new bank account. The good ones go into one table, each once. The others wait until you have looked. It needs no AI.",
            vec![described(
                "filePaths",
                "E-invoices",
                None,
                "The whole path of an e-invoice, or of a folder with e-invoices.",
            )],
            nodes,
            edges(&[
                ("start", "check", None),
                ("check", "keep", None),
                ("keep", "tell", None),
                ("tell", "end", None),
            ]),
        ),
        TemplateStart::Event {
            kind: WatcherKind::FolderChanged,
            words: None,
            pattern: Some("*.xml, *.pdf".into()),
            folder: true,
        },
    )
}

/// The person can build other steps instead of the message without having to
/// take its input away as well.
fn brought(input: WorkflowInput) -> WorkflowInput {
    WorkflowInput {
        required: false,
        ..input
    }
}

/// It only tells, so a look on Home and its automation share one memory
/// (`lookout.rs`).
fn new_files() -> Template {
    let nodes = vec![
        start(),
        tell(
            "tell",
            (MAIN, row(1)),
            "Tell me",
            "New files",
            "{{input.fileNames}}",
        ),
        end(row(2)),
    ];
    starts_with(
        template(
            "new-files",
            "Tell Me About New Files",
            "everyday",
            "Puts the names of new files in a folder into your Inbox. It only looks: no file is opened, moved or changed. It needs no AI.",
            vec![brought(long_text(
                "fileNames",
                "New files",
                None,
                "Orchevia fills this in when files arrive.",
            ))],
            nodes,
            edges(&[("start", "tell", None), ("tell", "end", None)]),
        ),
        TemplateStart::Event {
            kind: WatcherKind::FolderChanged,
            words: None,
            pattern: None,
            folder: true,
        },
    )
}

fn new_headlines() -> Template {
    let nodes = vec![
        start(),
        tell(
            "tell",
            (MAIN, row(1)),
            "Tell me",
            "New headlines",
            "{{input.entryList}}",
        ),
        end(row(2)),
    ];
    starts_with(
        template(
            "new-headlines",
            "Tell Me About New Headlines",
            "everyday",
            "Puts the new headlines of a news site, blog, podcast or channel into your Inbox, with their links. It needs no AI.",
            vec![brought(long_text(
                "entryList",
                "New headlines",
                None,
                "Orchevia fills this in when there is something new.",
            ))],
            nodes,
            edges(&[("start", "tell", None), ("tell", "end", None)]),
        ),
        event(WatcherKind::NewEntry),
    )
}

fn website_check() -> Template {
    let mut look = read_page(
        "look",
        row(1),
        "Open the website",
        "{{input.site}}",
        Keep::Text,
    );
    // A computer that wakes up has no network for a moment.
    look.config.retry = Some(RetryPolicy {
        max_attempts: 3,
        delay_ms: 60_000,
        backoff: false,
    });
    let nodes = vec![
        start(),
        look,
        list(
            "today",
            row(2),
            "Only once a day",
            "{{input.site}} {{run.date}}",
            vec![DataOp::New {
                field: String::new(),
            }],
        ),
        question(
            "first",
            row(3),
            "Is it the first time today?",
            "node.today.output",
            ConditionOp::NotEquals,
            "",
        ),
        tell(
            "tell",
            (MAIN, row(4)),
            "Tell me",
            "Your website does not answer",
            "{{input.site}} could not be opened. You see the reason in this run. Orchevia looks again by itself, and you hear about it once a day at most.",
        ),
        end(row(5)),
    ];
    starts_with(
        template(
            "website-check",
            "Is My Website Up?",
            "everyday",
            "Opens your website every 15 minutes and tells you when it does not answer, at most once a day. It needs no AI.",
            vec![described("site", "Your website", None, "For example https://www.example.com")],
            nodes,
            edges(&[
                ("start", "look", None),
                ("look", "end", None),
                ("look", "today", Some("failure")),
                ("today", "first", None),
                ("first", "tell", Some("true")),
                ("first", "end", Some("false")),
                ("tell", "end", None),
            ]),
        ),
        TemplateStart::Time {
            at: ScheduleKind::Interval { every_secs: 900 },
        },
    )
}
