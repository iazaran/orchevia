//! The public registry of apps (MCP servers), v1.2.0: thousands of apps
//! that nobody at Orchevia has looked at. This turns an entry into the
//! command, arguments and keys of an app, for the person to look over and
//! save. Nothing starts here.
//!
//! Anyone can publish there. The registry checks only that a publisher owns
//! the website or GitHub account in the name of the entry, so that name is
//! what the interface shows first.

use crate::services::{download, plain, shorten};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::cmp::Reverse;

const REGISTRY: &str = "https://registry.modelcontextprotocol.io/v0.1/servers";
const PAGE: usize = 100;
const MAX_PAGES: usize = 3;
const MAX_PAGE_BYTES: usize = 5_000_000;
const SHOWN: usize = 40;
const MAX_VALUES: usize = 8;

/// A value the person gives, as a saved key.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppValue {
    pub variable: String,
    pub help: String,
    /// Arguments that are only right together with this value.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistryApp {
    /// Name of the entry, such as `com.example/tasks`.
    pub id: String,
    pub name: String,
    pub about: String,
    /// `example.com` or `github.com/example`: whom the registry checked.
    pub publisher: String,
    pub website: String,
    /// Day of the last change.
    pub updated: String,
    /// The site that gets what steps send. Empty for a program that runs on
    /// this computer.
    pub host: String,
    pub command: String,
    pub args: Vec<String>,
    pub needed: Vec<AppValue>,
    pub optional: Vec<AppValue>,
    /// Parts of `args` that the person replaces.
    pub placeholders: Vec<String>,
}

/// Apps whose name or description has every word, the likeliest first.
pub async fn search(query: &str) -> Result<Vec<RegistryApp>, String> {
    let words: Vec<String> = query
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_string)
        .collect();
    // The registry looks for one text in the names of its entries.
    let Some(longest) = words.iter().max_by_key(|word| word.len()) else {
        return Err("Enter a word to search for.".into());
    };
    if longest.chars().count() < 2 {
        return Err("Enter at least two letters.".into());
    }
    let mut found = Vec::new();
    let mut cursor = String::new();
    for _ in 0..MAX_PAGES {
        let mut address = reqwest::Url::parse(REGISTRY).map_err(|error| error.to_string())?;
        address
            .query_pairs_mut()
            .append_pair("search", longest)
            .append_pair("version", "latest")
            .append_pair("limit", &PAGE.to_string());
        if !cursor.is_empty() {
            address.query_pairs_mut().append_pair("cursor", &cursor);
        }
        let (text, _) = download(address.as_str(), MAX_PAGE_BYTES, None).await?;
        let page: Value =
            serde_json::from_str(&text).map_err(|_| "The app registry sent an unknown answer.")?;
        found.extend(read_page(&page, &words));
        cursor = said(&page["metadata"]["nextCursor"]);
        if cursor.is_empty() {
            break;
        }
    }
    Ok(sorted(found, &words))
}

fn sorted(mut found: Vec<RegistryApp>, words: &[String]) -> Vec<RegistryApp> {
    let joined = words.concat();
    found.sort_by_cached_key(|app| {
        let name = app.name.to_lowercase();
        // `stripe` from the owner of stripe.com before anyone else's.
        let own = app
            .publisher
            .rsplit('.')
            .nth(1)
            .is_some_and(|site| site.eq_ignore_ascii_case(&joined));
        let github = app.publisher.starts_with("github.com/");
        let exact = name.replace(' ', "") == joined;
        (!own, github, !exact, Reverse(app.updated.clone()))
    });
    found.dedup_by(|a, b| a.id == b.id);
    found.truncate(SHOWN);
    found
}

fn read_page(page: &Value, words: &[String]) -> Vec<RegistryApp> {
    let entries = page["servers"].as_array().map_or(&[][..], Vec::as_slice);
    entries
        .iter()
        .filter(|entry| {
            let about = &entry["_meta"]["io.modelcontextprotocol.registry/official"];
            about["status"] == "active" && about["isLatest"] != false
        })
        .filter_map(read_app)
        .filter(|app| {
            let text = format!("{} {} {}", app.id, app.name, app.about).to_lowercase();
            words.iter().all(|word| text.contains(word.as_str()))
        })
        .collect()
}

fn said(value: &Value) -> String {
    value.as_str().unwrap_or_default().trim().to_string()
}

fn list(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

/// `com.example.shop/tasks` belongs to shop.example.com.
fn publisher(id: &str) -> Option<String> {
    let owner = id.split('/').next()?;
    let ok = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_');
    if owner.is_empty() || !owner.chars().all(ok) {
        return None;
    }
    Some(match owner.strip_prefix("io.github.") {
        Some(account) => format!("github.com/{account}"),
        None => owner.rsplit('.').collect::<Vec<_>>().join("."),
    })
}

fn read_app(entry: &Value) -> Option<RegistryApp> {
    let server = &entry["server"];
    let id = said(&server["name"]);
    let short = id
        .rsplit('/')
        .next()
        .unwrap_or(&id)
        .replace(['-', '_'], " ");
    let title = plain(&said(&server["title"]));
    let mut app = RegistryApp {
        publisher: publisher(&id)?,
        name: shorten(if title.is_empty() { &short } else { &title }, 60),
        about: shorten(&plain(&said(&server["description"])), 200),
        website: [&server["websiteUrl"], &server["repository"]["url"]]
            .into_iter()
            .map(said)
            .find(|address| address.starts_with("https://"))
            .unwrap_or_default(),
        updated: said(&entry["_meta"]["io.modelcontextprotocol.registry/official"]["updatedAt"])
            .chars()
            .take(10)
            .collect(),
        id,
        host: String::new(),
        command: String::new(),
        args: vec![],
        needed: vec![],
        optional: vec![],
        placeholders: vec![],
    };
    // Online first: then nothing unknown runs on this computer.
    let ready = list(&server["remotes"])
        .iter()
        .any(|remote| online(&mut app, remote).is_some())
        || list(&server["packages"])
            .iter()
            .any(|package| program(&mut app, package).is_some());
    let values = || app.needed.iter().chain(&app.optional);
    let fits = ready
        && values().all(|value| variable_ok(&value.variable))
        && !app.args.iter().any(|arg| arg.contains(['\0', '\n', '\r']));
    fits.then_some(app)
}

/// Not one that changes how programs start.
fn variable_ok(name: &str) -> bool {
    let ok = |c: char| c.is_ascii_alphanumeric() || c == '_';
    !name.is_empty()
        && name.len() <= 100
        && !name.starts_with(|c: char| c.is_ascii_digit())
        && name.chars().all(ok)
        && !["PATH", "HOME", "SHELL", "NODE_OPTIONS", "BASH_ENV", "ENV"].contains(&name)
        && !["LD_", "DYLD_", "PYTHON", "NPM_CONFIG_", "npm_config_"]
            .iter()
            .any(|start| name.starts_with(start))
}

fn variable_of(text: &str) -> String {
    let name: String = text
        .chars()
        .map(|c| match c {
            c if c.is_ascii_alphanumeric() => c.to_ascii_uppercase(),
            _ => '_',
        })
        .collect();
    let name = name.trim_matches('_');
    match name.starts_with(|c: char| c.is_ascii_digit()) {
        true => format!("APP_{name}"),
        false => name.to_string(),
    }
}

/// `https://{region}.example.com` with the default of each part, or
/// `<region>` for the person to replace.
fn filled(app: &mut RegistryApp, text: &str, variables: &Value) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some((before, after)) = rest.split_once('{') {
        let Some((name, end)) = after.split_once('}') else {
            break;
        };
        out.push_str(before);
        let default = said(&variables[name]["default"]);
        if default.is_empty() {
            let mark = format!("<{name}>");
            out.push_str(&mark);
            if !app.placeholders.contains(&mark) {
                app.placeholders.push(mark);
            }
        } else {
            out.push_str(&default);
        }
        rest = end;
    }
    out + rest
}

fn online(app: &mut RegistryApp, remote: &Value) -> Option<()> {
    if !matches!(remote["type"].as_str(), Some("streamable-http" | "sse")) {
        return None;
    }
    app.placeholders.clear();
    let address = filled(app, &said(&remote["url"]), &remote["variables"]);
    let host = public_host(&address.replace(['<', '>'], ""))?;
    let mut args = vec!["-y".into(), "mcp-remote".into(), address];
    let (mut needed, mut optional) = (vec![], vec![]);
    for header in list(&remote["headers"]) {
        let name = said(&header["name"]);
        let token = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '_');
        if name.is_empty() || !name.chars().all(token) {
            return None;
        }
        let required = header["isRequired"] == true;
        let (value, variables) = header_value(app, &name, header);
        let line = vec!["--header".to_string(), format!("{name}:{value}")];
        if variables.is_empty() {
            // Always the same, such as a version.
            if !value.is_empty() {
                args.extend(line);
            }
        } else if required {
            args.extend(line);
            needed.extend(variables);
        } else if let [one] = variables.as_slice() {
            let args = line;
            optional.push(AppValue {
                args,
                ..one.clone()
            });
        }
    }
    optional.truncate(MAX_VALUES);
    app.command = "npx".into();
    app.host = host;
    app.args = args;
    app.needed = needed;
    app.optional = optional;
    Some(())
}

/// The value of a header, with `${NAME}` where a saved key goes.
fn header_value(app: &RegistryApp, name: &str, header: &Value) -> (String, Vec<AppValue>) {
    let own = variable_of(app.id.rsplit('/').next().unwrap_or_default());
    let help = |value: &Value| shorten(&plain(&said(&value["description"])), 300);
    let value = said(&header["value"]);
    let mut variables = vec![];
    if value.contains('{') {
        let mut out = String::new();
        let mut rest = value.as_str();
        while let Some((before, after)) = rest.split_once('{') {
            let Some((part, end)) = after.split_once('}') else {
                break;
            };
            out.push_str(before.trim_end_matches('$'));
            let about = &header["variables"][part];
            let default = said(&about["default"]);
            if default.is_empty() {
                let variable = variable_of(part);
                out.push_str(&format!("${{{variable}}}"));
                variables.push(AppValue {
                    variable,
                    help: match help(about) {
                        text if text.is_empty() => help(header),
                        text => text,
                    },
                    args: vec![],
                });
            } else {
                out.push_str(&default);
            }
            rest = end;
        }
        return (out + rest, variables);
    }
    if !value.is_empty() {
        return (value, variables);
    }
    let about = help(header);
    let hints = format!("{about} {}", said(&header["placeholder"])).to_lowercase();
    let signs_in = name.eq_ignore_ascii_case("authorization");
    let variable = if signs_in {
        format!("{own}_KEY")
    } else {
        variable_of(name)
    };
    let word = if signs_in && !hints.contains("basic ") && !hints.contains("without bearer") {
        "Bearer "
    } else {
        ""
    };
    variables.push(AppValue {
        variable: variable.clone(),
        help: about,
        args: vec![],
    });
    (format!("{word}${{{variable}}}"), variables)
}

/// The host of an https address that is not on this network.
fn public_host(address: &str) -> Option<String> {
    let url = reqwest::Url::parse(address).ok()?;
    let host = url.host_str()?.to_string();
    let named = host.contains('.')
        && !host.ends_with(|c: char| c.is_ascii_digit())
        && !host.starts_with('[')
        && ![".local", ".internal", ".localhost", ".lan", ".home.arpa"]
            .iter()
            .any(|end| host.ends_with(end));
    let plain = url.scheme() == "https" && url.username().is_empty() && url.password().is_none();
    (named && plain).then_some(host)
}

fn program(app: &mut RegistryApp, package: &Value) -> Option<()> {
    if package["transport"]["type"] != "stdio" {
        return None;
    }
    let kind = package["registryType"].as_str()?;
    let name = said(&package["identifier"]);
    let version = said(&package["version"]);
    let version_ok = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '+' | '-');
    if !version.chars().all(version_ok) || version == "latest" {
        return None;
    }
    let ok = |more: &str| {
        name.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '@')
            && !name.contains("..")
            && name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || more.contains(c))
    };
    // What such an option does to this computer cannot be told from here.
    let usual = |arg: &Value| {
        let text = format!("{}{}", said(&arg["name"]), said(&arg["value"]));
        matches!(text.as_str(), "-y" | "--yes" | "-i" | "--rm" | "run")
    };
    if !list(&package["runtimeArguments"]).iter().all(usual) {
        return None;
    }
    // One fixed version: what was looked over is what runs.
    let at = |sign: &str| match version.is_empty() {
        true => name.clone(),
        false => format!("{name}{sign}{version}"),
    };
    let (mut needed, mut optional) = (vec![], vec![]);
    for item in list(&package["environmentVariables"]) {
        let value = AppValue {
            variable: said(&item["name"]),
            help: shorten(&plain(&said(&item["description"])), 300),
            args: vec![],
        };
        if item["isRequired"] == true && said(&item["default"]).is_empty() {
            needed.push(value);
        } else if variable_ok(&value.variable) {
            optional.push(value);
        }
    }
    let (command, mut args) = match kind {
        "npm" if ok("@/._~-") => ("npx", vec!["-y".to_string(), at("@")]),
        "pypi" if ok("._-") => ("uvx", vec![at("@")]),
        "oci" if ok("./:_@-") => {
            let mut args = vec!["run".to_string(), "-i".into(), "--rm".into()];
            for value in &needed {
                args.extend(["-e".to_string(), value.variable.clone()]);
            }
            let tagged = name.contains('@') || name.rsplit('/').next()?.contains(':');
            args.push(if tagged { name.clone() } else { at(":") });
            // Docker gets only the variables that are named before the image.
            optional.clear();
            ("docker", args)
        }
        _ => return None,
    };
    app.placeholders.clear();
    for item in list(&package["packageArguments"]) {
        let name = said(&item["name"]);
        let given = [&item["value"], &item["default"]]
            .into_iter()
            .map(said)
            .find(|text| !text.is_empty());
        let required = item["isRequired"] == true;
        let hint = [&item["valueHint"], &item["name"]]
            .into_iter()
            .map(|text| said(text).trim_start_matches('-').to_string())
            .find(|text| !text.is_empty())
            .unwrap_or_else(|| "value".into());
        let value = match given {
            Some(text) => filled(app, &text, &item["variables"]),
            None if required && item["format"] != "boolean" => {
                let mark = format!("<{hint}>");
                app.placeholders.push(mark.clone());
                mark
            }
            // An option that needs no value, or that is not needed.
            None => String::new(),
        };
        if value.is_empty() && !required {
            continue;
        }
        if item["type"] == "named" && !name.is_empty() {
            args.push(name);
        }
        if !value.is_empty() {
            args.push(value);
        }
    }
    optional.truncate(MAX_VALUES);
    app.host = String::new();
    app.command = command.into();
    app.args = args;
    app.needed = needed;
    app.optional = optional;
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn app(server: Value) -> Option<RegistryApp> {
        let official =
            json!({"status": "active", "isLatest": true, "updatedAt": "2026-11-13T20:03:00Z"});
        read_app(&json!({
            "server": server,
            "_meta": {"io.modelcontextprotocol.registry/official": official}
        }))
    }

    #[test]
    fn an_online_app_gets_its_key_from_the_saved_ones() {
        let found = app(json!({
            "name": "com.example.shop/task-list",
            "description": "Tasks <b>for</b> teams",
            "websiteUrl": "https://shop.example.com",
            "remotes": [{
                "type": "streamable-http",
                "url": "https://{region}.example.com/mcp",
                "variables": {"region": {"choices": ["eu", "us"]}},
                "headers": [
                    {"name": "Authorization", "isRequired": true, "description": "Your key"},
                    {"name": "X-Team", "value": "{team_id}", "variables": {"team_id": {"description": "Team"}}},
                    {"name": "X-Version", "value": "2"}
                ]
            }],
            "packages": [{"registryType": "npm", "identifier": "x", "transport": {"type": "stdio"}}]
        }))
        .unwrap();
        assert_eq!(found.publisher, "shop.example.com");
        assert_eq!(found.name, "task list");
        assert_eq!(found.host, "region.example.com");
        assert_eq!(found.placeholders, ["<region>"]);
        assert_eq!(found.updated, "2026-11-13");
        assert_eq!(
            [vec![found.command], found.args].concat(),
            [
                "npx",
                "-y",
                "mcp-remote",
                "https://<region>.example.com/mcp",
                "--header",
                "Authorization:Bearer ${TASK_LIST_KEY}",
                "--header",
                "X-Version:2"
            ]
        );
        assert_eq!(found.needed[0].variable, "TASK_LIST_KEY");
        assert_eq!(found.needed[0].help, "Your key");
        assert_eq!(found.optional[0].variable, "TEAM_ID");
        assert_eq!(found.optional[0].args, ["--header", "X-Team:${TEAM_ID}"]);
    }

    #[test]
    fn a_program_runs_in_one_fixed_version() {
        let package = |kind: &str, name: &str| {
            app(json!({
                "name": "io.github.someone/files",
                "title": "Files",
                "packages": [{
                    "registryType": kind, "identifier": name, "version": "1.2.0",
                    "transport": {"type": "stdio"},
                    "environmentVariables": [
                        {"name": "FILES_KEY", "isRequired": true, "description": "Key"},
                        {"name": "FILES_MODE", "default": "fast"}
                    ],
                    "packageArguments": [
                        {"type": "positional", "value": "serve"},
                        {"type": "named", "name": "--out", "isRequired": true},
                        {"type": "named", "name": "--db"}
                    ]
                }]
            }))
            .map(|app| [vec![app.command], app.args].concat().join(" "))
        };
        let run = |kind, name| package(kind, name).unwrap_or_default();
        assert_eq!(
            run("npm", "@a/files"),
            "npx -y @a/files@1.2.0 serve --out <out>"
        );
        assert_eq!(run("pypi", "files"), "uvx files@1.2.0 serve --out <out>");
        assert_eq!(
            run("oci", "ghcr.io/a/files"),
            "docker run -i --rm -e FILES_KEY ghcr.io/a/files:1.2.0 serve --out <out>"
        );
        assert_eq!(run("npm", "--registry=https://bad.example"), "");
        assert_eq!(run("npm", "../files"), "");
        assert_eq!(run("mcpb", "https://a.example/x.mcpb"), "");
    }

    #[test]
    fn what_could_harm_this_computer_is_left_out() {
        let remote = |url: &str| {
            app(json!({"name": "a.b/c", "remotes": [{"type": "sse", "url": url}]})).is_some()
        };
        assert!(remote("https://a.example/sse"));
        for url in [
            "http://a.example",
            "https://127.0.0.1/mcp",
            "https://localhost/mcp",
            "https://printer.local/mcp",
            "https://me:pass@a.example/mcp",
            "file:///etc/passwd",
        ] {
            assert!(!remote(url), "{url}");
        }
        let package = |more: Value| {
            let mut package = json!({"registryType": "oci", "identifier": "a/b:1", "transport": {"type": "stdio"}});
            package
                .as_object_mut()
                .unwrap()
                .extend(more.as_object().unwrap().clone());
            app(json!({"name": "a.b/c", "packages": [package]})).is_some()
        };
        assert!(package(json!({})));
        assert!(!package(
            json!({"runtimeArguments": [{"type": "named", "name": "-v", "value": "/:/host"}]})
        ));
        assert!(!package(
            json!({"environmentVariables": [{"name": "LD_PRELOAD", "isRequired": true}]})
        ));
    }

    #[test]
    fn the_company_itself_comes_first() {
        let entry = |name: &str, updated: &str| {
            json!({
                "server": {"name": name, "remotes": [{"type": "sse", "url": "https://a.example/mcp"}]},
                "_meta": {"io.modelcontextprotocol.registry/official": {"status": "active", "updatedAt": updated}}
            })
        };
        let page = json!({"servers": [
            entry("io.github.x/stripe", "2026-12-01"),
            entry("com.other/stripe", "2026-12-02"),
            entry("com.stripe/mcp", "2026-01-01"),
            entry("com.unrelated/tool", "2026-12-03"),
            {"server": {"name": "com.gone/stripe"}, "_meta": {"io.modelcontextprotocol.registry/official": {"status": "deleted"}}}
        ]});
        let words = ["stripe".to_string()];
        let ids: Vec<String> = sorted(read_page(&page, &words), &words)
            .into_iter()
            .map(|app| app.id)
            .collect();
        assert_eq!(
            ids,
            ["com.stripe/mcp", "com.other/stripe", "io.github.x/stripe"]
        );
    }

    /// `ORCHEVIA_REGISTRY_FILE` is a saved list of entries.
    #[test]
    #[ignore = "reads a file that was downloaded by hand"]
    fn real_entries() {
        let file = std::env::var("ORCHEVIA_REGISTRY_FILE").unwrap();
        let all: Vec<Value> = serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap();
        let read: Vec<_> = all.iter().filter_map(read_app).collect();
        eprintln!("{} of {}", read.len(), all.len());
        for app in read.iter().step_by(read.len() / 60) {
            eprintln!(
                "{} | {} | {} {} | {:?}",
                app.publisher,
                app.name,
                app.command,
                app.args.join(" "),
                app.needed
            );
        }
    }
}
