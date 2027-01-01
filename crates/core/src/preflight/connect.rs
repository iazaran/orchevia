//! Whether the services of a workflow answer at all.
//!
//! This only happens after a click, and [`super::Report::contacts`] has named
//! the hosts before. A website or an AI service gets one request for the head
//! of its start page: no key, no path, no text of the workflow. A mail server
//! gets a connection, and nobody signs in. No AI is asked.

use super::{Ask, Contact, Finding, Severity};
use std::time::Duration;

const PATIENCE: Duration = Duration::from_secs(10);

/// Ask everybody at the same time. `super::contacts` says whom.
pub async fn connect(contacts: Vec<Contact>) -> Result<Vec<Finding>, String> {
    let asked: Vec<_> = contacts
        .into_iter()
        .map(|contact| tokio::spawn(answer(contact)))
        .collect();
    let mut findings = Vec::new();
    for one in asked {
        findings.push(
            one.await
                .map_err(|_| "The check of the connections stopped.".to_string())?,
        );
    }
    findings.sort_by_key(|one| match one.severity {
        Severity::Stops => 0,
        Severity::MayStop => 1,
        Severity::Fine => 2,
    });
    Ok(findings)
}

async fn answer(contact: Contact) -> Finding {
    let Contact { name, ask, about } = contact;
    let (severity, problem, fix) = match ask {
        Ask::Site(url) => match site(url).await {
            Ok(()) => fine(format!("{name} answers.")),
            Err(problem) => (
                Severity::MayStop,
                format!("{name} {problem}"),
                Some("Check your internet connection and the address, then try again.".into()),
            ),
        },
        Ask::Mail(host) => match within(crate::mailbox::answers(&host)).await {
            Ok(()) => fine(format!("The mail server {host} answers.")),
            Err(problem) => (
                Severity::MayStop,
                problem,
                Some("Check your internet connection and the server in the automation.".into()),
            ),
        },
        Ask::LocalAi { connection, model } => {
            match within(crate::direct::models(&connection)).await {
                Err(_) => (
                    Severity::Stops,
                    format!("{name} does not answer."),
                    Some("Start the program, then check the connections again.".into()),
                ),
                Ok(models) if !has_model(&models, &model) => (
                    Severity::MayStop,
                    format!("{name} answers, but it does not list the model “{model}”."),
                    Some(
                        "Download the model there, or choose another one in Settings → AI agents."
                            .into(),
                    ),
                ),
                Ok(_) => fine(format!("{name} answers.")),
            }
        }
        Ask::GitHub => {
            let runner = crate::github::GhRunner::default();
            let status =
                tokio::task::spawn_blocking(move || crate::github::auth_status(&runner)).await;
            if status.is_ok_and(|status| status.authenticated) {
                fine("The GitHub CLI is signed in.".into())
            } else {
                (
                    Severity::MayStop,
                    "The GitHub CLI is not signed in, or github.com did not answer.".into(),
                    Some("Run “gh auth login” in a terminal, then check again.".into()),
                )
            }
        }
    };
    Finding {
        severity,
        problem,
        fix,
        ..about
    }
}

fn fine(found: String) -> (Severity, String, Option<String>) {
    (Severity::Fine, found, None)
}

async fn within<T>(
    asked: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    tokio::time::timeout(PATIENCE, asked)
        .await
        .unwrap_or_else(|_| Err("There was no answer in time.".into()))
}

/// `llama3.2` is short for `llama3.2:latest`.
fn has_model(models: &[crate::direct::ModelInfo], model: &str) -> bool {
    let model = model.trim();
    let latest = format!("{model}:latest");
    model.is_empty()
        || models.is_empty()
        || (models.iter()).any(|known| known.id == model || known.id == latest)
}

/// Any answer will do, also one that refuses.
async fn site(url: reqwest::Url) -> Result<(), &'static str> {
    let own = (url.host_str()).is_some_and(crate::web_request::names_own_network);
    let client = reqwest::Client::builder()
        .timeout(PATIENCE)
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(concat!("Orchevia/", env!("CARGO_PKG_VERSION")));
    let client = if own { client.no_proxy() } else { client };
    let client = (client.build()).map_err(|_| "could not be asked.")?;
    let answer = client.head(url).send().await;
    answer.map(drop).map_err(|error| {
        if error.is_timeout() {
            "did not answer in time."
        } else {
            "does not answer."
        }
    })
}
