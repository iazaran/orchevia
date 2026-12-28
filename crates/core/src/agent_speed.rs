//! Model discovery and on-demand speed checks. Ask the installed CLI about the signed-in account
//! and model, never start a turn. No profile arguments, account details or
//! raw responses are forwarded to the UI or saved on disk by Orchevia.

use crate::agents::{AdapterKind, AgentSpeed};
use crate::process::{isolate_process_group, spawn_retrying, ProcessGroup, MAX_STREAM_BYTES};
use serde_json::Value;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

const UNKNOWN: &str =
    "Could not verify Fast. Check the installed CLI and sign-in, then try again or use Normal.";
const UNAVAILABLE: &str =
    "Fast is unavailable for this CLI, account or model. Choose Normal or check another model.";

pub(crate) fn valid_model(model: &str) -> bool {
    model.len() <= 120
        && model.starts_with(|c: char| c.is_ascii_alphanumeric())
        && model
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

/// Only display and invocation metadata crosses the desktop boundary. A CLI's
/// signed-in list is a recommendation source, never a guarantee of paid access.
#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelCatalog {
    pub signed_in: bool,
    /// Tells that a setup check used another account. Sixteen bits of a hash:
    /// enough to notice a change, too few to find out whose account it is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_tag: Option<String>,
    pub models: Vec<CliModel>,
    /// Only for Codex: what a command of this version looks like.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub codex_options: Option<crate::codex_options::CodexOptions>,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliModel {
    pub id: String,
    pub label: String,
    pub is_default: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_effort: Option<String>,
    /// Omitted when capability metadata is unavailable. Empty means unsupported.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub efforts: Option<Vec<EffortLevel>>,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EffortLevel {
    pub value: String,
    pub description: String,
}

impl ModelCatalog {
    pub fn model(&self, name: &str) -> Option<&CliModel> {
        self.models
            .iter()
            .find(|m| {
                if name.is_empty() {
                    m.is_default
                } else {
                    m.id == name
                }
            })
            .or_else(|| {
                self.models
                    .iter()
                    .find(|m| m.resolved.as_deref() == Some(name))
            })
    }
}

fn short(s: &str) -> String {
    s.chars().filter(|c| !c.is_control()).take(200).collect()
}

// Claude reports supported levels but may omit the model's factory default.
// Never present this fallback as the user's configured session effort.
fn claude_default(model: &str) -> Option<&'static str> {
    match model {
        "claude-opus-5-6" | "claude-sonnet-5-6" | "claude-opus-5-5" | "claude-sonnet-5-5"
        | "claude-haiku-5-5" | "claude-fable-5-2" => Some("medium"),
        "claude-opus-4-7" => Some("xhigh"),
        "claude-opus-4-6" | "claude-sonnet-4-6" | "claude-opus-4-8" | "claude-opus-5"
        | "claude-sonnet-5" | "claude-fable-5" | "claude-fable-5-1" => Some("high"),
        _ => None,
    }
}

fn parse_catalog(adapter: AdapterKind, account: &Value, catalog: &Value) -> ModelCatalog {
    let claude = adapter == AdapterKind::Claude;
    let signed_in = if claude {
        account["apiProvider"] == "firstParty"
            && account["subscriptionType"]
                .as_str()
                .is_some_and(|s| !s.is_empty())
    } else {
        account["requiresOpenaiAuth"] == true && account["account"]["type"] == "chatgpt"
    };
    let mut models = Vec::new();
    for item in catalog[if claude { "models" } else { "data" }]
        .as_array()
        .into_iter()
        .flatten()
        .take(256)
    {
        let Some(id) = item[if claude { "value" } else { "model" }]
            .as_str()
            .filter(|s| valid_model(s))
        else {
            continue;
        };
        if item["hidden"] == true || item["available"] == false {
            continue;
        }
        let resolved = item["resolvedModel"].as_str().filter(|s| valid_model(s));
        let levels = &item[if claude {
            "supportedEffortLevels"
        } else {
            "supportedReasoningEfforts"
        }];
        // A missing capability is unknown even if another entry has levels.
        let efforts = if item["supportsEffort"] == false {
            Some(Vec::new())
        } else {
            levels.as_array().map(|levels| {
                levels
                    .iter()
                    .filter_map(|level| {
                        let value = level
                            .as_str()
                            .or_else(|| level["reasoningEffort"].as_str())?;
                        if !crate::agents::AgentEffort::supports(adapter, value) {
                            return None;
                        }
                        Some(EffortLevel {
                            value: value.into(),
                            description: short(level["description"].as_str().unwrap_or_default()),
                        })
                    })
                    .collect::<Vec<_>>()
            })
        };
        let default_effort = item["defaultReasoningEffort"]
            .as_str()
            .or_else(|| item["defaultEffortLevel"].as_str())
            .or_else(|| {
                if claude {
                    claude_default(resolved.unwrap_or(id))
                } else {
                    None
                }
            })
            .filter(|v| {
                efforts
                    .as_ref()
                    .is_some_and(|levels| levels.iter().any(|e| e.value == *v))
            });
        models.push(CliModel {
            id: id.into(),
            label: short(item["displayName"].as_str().unwrap_or(id)),
            is_default: id == "default" || item["isDefault"] == true,
            resolved: resolved.map(str::to_owned),
            default_effort: default_effort.map(str::to_owned),
            efforts,
        });
    }
    ModelCatalog {
        signed_in,
        account_tag: account_tag(adapter, if claude { account } else { &account["account"] }),
        models,
        codex_options: None,
    }
}

fn account_tag(adapter: AdapterKind, account: &Value) -> Option<String> {
    use sha2::{Digest, Sha256};
    let id = ["accountId", "id", "email"]
        .iter()
        .filter_map(|field| account[field].as_str())
        .map(str::trim)
        .find(|id| !id.is_empty())?;
    let hash = Sha256::digest(format!("orchevia-account:{adapter:?}:{id}"));
    Some(format!("{:02x}{:02x}", hash[0], hash[1]))
}

async fn listed_models(adapter: AdapterKind, program: &str) -> ModelCatalog {
    // These commands report names only. Do not infer account access or
    // supported effort from a model's name, or start an interactive session.
    let attempts: &[&[&str]] = match adapter {
        // Without the person's plugins where that is possible: OpenCode 2 has
        // no such option and refuses the first form.
        AdapterKind::OpenCode => &[&["models", "--pure"], &["models"]],
        AdapterKind::Antigravity => &[&["models"]],
        _ => return ModelCatalog::default(),
    };
    let mut catalog = ModelCatalog::default();
    for args in attempts {
        let spec = crate::process::CommandSpec {
            executable: program.into(),
            args: args.iter().map(|arg| (*arg).to_string()).collect(),
            working_dir: None,
            stdin: None,
        };
        let output = tokio::task::spawn_blocking(move || {
            crate::process::run_command(&spec, Some(Duration::from_secs(5)))
        })
        .await;
        let Ok(Ok(result)) = output else { break };
        // Another failure says nothing about the option, so the person's
        // plugins stay off.
        let refused = args.contains(&"--pure")
            && result.exit_code != Some(0)
            && [&result.stdout, &result.stderr].iter().any(|text| {
                text.lines().map(str::to_lowercase).any(|line| {
                    line.contains("pure")
                        && ["unknown", "unrecognized", "unexpected"]
                            .iter()
                            .any(|word| line.contains(word))
                })
            });
        if result.timed_out || (result.exit_code != Some(0) && !refused) {
            break;
        }
        if result.exit_code == Some(0) {
            for id in result
                .stdout
                .lines()
                .map(str::trim)
                .filter(|s| {
                    !s.is_empty()
                        && s.len() <= 120
                        && s.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"._-/:".contains(&b))
                        && if adapter == AdapterKind::OpenCode {
                            s.contains('/')
                        } else {
                            s.contains('-')
                        }
                })
                .take(256)
            {
                catalog.models.push(CliModel {
                    id: id.into(),
                    label: id.into(),
                    is_default: false,
                    resolved: None,
                    default_effort: None,
                    efforts: None,
                });
            }
            break;
        }
    }
    catalog
}

pub async fn inspect_models(mut tool: crate::tools::ToolStatus) -> crate::tools::ToolStatus {
    let Some(adapter) = AdapterKind::parse(&tool.id) else {
        return tool;
    };
    let Some(program) = &tool.path else {
        return tool;
    };
    let env = crate::tools::search_environment();
    let mut catalog = if adapter.supports_profile_controls() {
        tokio::time::timeout(Duration::from_secs(8), initialize(adapter, None, program))
            .await
            .ok()
            .flatten()
            .map(|(account, models)| parse_catalog(adapter, &account, &models))
            .unwrap_or_default()
    } else {
        listed_models(adapter, program).await
    };
    if adapter == AdapterKind::Codex {
        let program = std::path::PathBuf::from(program);
        let asks = move || crate::codex_options::of_program(&program, None);
        catalog.codex_options = tokio::task::spawn_blocking(asks).await.ok();
    }
    tool.catalog = Some(catalog);
    crate::tools::remember_catalog(&env, &tool);
    tool
}

/// Explicit paths are only probed on a deliberate check in the profile editor.
pub async fn inspect_executable(
    adapter: AdapterKind,
    executable: String,
) -> Result<crate::tools::ToolStatus, String> {
    if adapter == AdapterKind::Custom || !std::path::Path::new(&executable).is_absolute() {
        return Err("Choose a built-in CLI and enter its full executable path.".into());
    }
    let path = crate::tools::find_executable(&executable)
        .ok_or("Executable not found. Check the full path and try again.")?;
    let version = tokio::task::spawn_blocking(move || {
        crate::tools::probe_version(&path, &["--version".into()])
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(inspect_models(crate::tools::ToolStatus {
        id: adapter.as_str().into(),
        display_name: adapter.display_name().into(),
        installed: true,
        version,
        path: Some(executable),
        catalog: None,
    })
    .await)
}

/// SDK initialization returns the *selected* session state, alongside the
/// catalog and account. A bundled model or API key alone cannot prove access.
fn claude_available(info: &Value, model: &str) -> bool {
    let account = &info["account"];
    info["fast_mode_state"] == "on"
        && info
            .get("fast_mode_disabled_reason")
            .is_none_or(Value::is_null)
        && account["apiProvider"] == "firstParty"
        && account["subscriptionType"]
            .as_str()
            .is_some_and(|s| !s.is_empty())
        && info["models"].as_array().is_some_and(|models| {
            models.iter().any(|item| {
                (item["value"] == model || item["resolvedModel"] == model)
                    && item["supportsFastMode"] == true
            })
        })
}

fn codex_available(account: &Value, catalog: &Value, model: &str) -> bool {
    account["requiresOpenaiAuth"] == true
        && account["account"]["type"] == "chatgpt"
        && catalog["data"].as_array().is_some_and(|items| {
            items.iter().any(|item| {
                item["model"] == model
                    && item["hidden"] == false
                    && item["serviceTiers"]
                        .as_array()
                        .is_some_and(|tiers| tiers.iter().any(|t| t["id"] == "priority"))
            })
        })
}

/// Use only initialize, account/read and model/list. Codex closes its server
/// on EOF, so keep stdin open until both replies arrive (in either order).
async fn initialize(
    adapter: AdapterKind,
    model: Option<&str>,
    program: &str,
) -> Option<(Value, Value)> {
    let mut args = Vec::new();
    let requests = match adapter {
        AdapterKind::Claude => {
            args.extend([
                "-p",
                "--safe-mode",
                "--no-session-persistence",
                "--output-format",
                "stream-json",
                "--verbose",
                "--input-format",
                "stream-json",
                "--tools",
                "",
                "--strict-mcp-config",
                "--mcp-config",
                r#"{"mcpServers":{}}"#,
            ]);
            if let Some(model) = model {
                args.extend(["--model", model]);
                args.extend(AgentSpeed::Fast.claude_arguments());
            }
            r#"{"type":"control_request","request_id":"1","request":{"subtype":"initialize"}}
"#
        }
        AdapterKind::Codex => {
            args.extend(["app-server", "--stdio"]);
            r#"{"id":0,"method":"initialize","params":{"clientInfo":{"name":"orchevia","title":"Orchevia","version":"1"}}}
{"method":"initialized","params":{}}
{"id":1,"method":"account/read","params":{"refreshToken":false}}
{"id":2,"method":"model/list","params":{"limit":100}}
"#
        }
        _ => return None,
    };
    let args: Vec<String> = args.into_iter().map(str::to_string).collect();
    let mut command = tokio::process::Command::from(crate::process::command(program, &args));
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    isolate_process_group(command.as_std_mut());
    let mut child = spawn_retrying(|| command.spawn()).ok()?;
    let _group = ProcessGroup::new(child.id()).ok()?;
    let mut input = child.stdin.take()?;
    let output = child.stdout.take()?.take(MAX_STREAM_BYTES as u64);
    input.write_all(requests.as_bytes()).await.ok()?;
    let mut lines = BufReader::new(output).lines();
    let (mut account, mut catalog) = (None, None);
    while let Some(line) = lines.next_line().await.ok()? {
        let event: Value = serde_json::from_str(&line).ok()?;
        if adapter == AdapterKind::Claude {
            if event["type"] == "control_response" && event["response"]["request_id"] == "1" {
                let info = &event["response"]["response"];
                return Some((info["account"].clone(), info.clone()));
            }
        } else {
            if event.get("error").is_some() {
                return None;
            }
            match event["id"].as_u64() {
                Some(1) => account = event.get("result").cloned(),
                Some(2) => catalog = event.get("result").cloned(),
                _ => continue,
            }
            if let (Some(user), Some(models)) = (&account, &catalog) {
                return Some((user.clone(), models.clone()));
            }
        }
    }
    None
}

async fn check(adapter: AdapterKind, model: &str, program: &str) -> Option<bool> {
    let (account, catalog) = initialize(adapter, Some(model), program).await?;
    Some(if adapter == AdapterKind::Claude {
        claude_available(&catalog, model)
    } else {
        codex_available(&account, &catalog, model)
    })
}

pub async fn verify_agent_speed(adapter: AdapterKind, model: &str) -> Result<(), String> {
    if !adapter.supports_profile_controls() || !valid_model(model) {
        return Err(UNAVAILABLE.into());
    }
    let program = crate::tools::find_executable(adapter.default_executable()).ok_or(UNKNOWN)?;
    let program = program.to_string_lossy();
    match tokio::time::timeout(Duration::from_secs(12), check(adapter, model, &program)).await {
        Ok(Some(true)) => Ok(()),
        Ok(Some(false)) => Err(UNAVAILABLE.into()),
        _ => Err(UNKNOWN.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn signed_in_model_lists_keep_native_effort_and_exclude_account_fields() {
        let account =
            json!({"account":{"type":"chatgpt","email":"private"},"requiresOpenaiAuth":true});
        let raw = json!({"data":[{"model":"hidden","hidden":true},{"model":"gpt-6.3-astra","isDefault":true,
            "supportedReasoningEfforts":[{"reasoningEffort":"high","description":"More depth"},{"reasoningEffort":"persistent"}],
            "defaultReasoningEffort":"high"}]});
        let codex = parse_catalog(AdapterKind::Codex, &account, &raw);
        assert!(codex.signed_in);
        let tag = codex.account_tag.clone().unwrap();
        assert_eq!(tag.len(), 4);
        let mut other = account.clone();
        other["account"]["email"] = json!("someone else");
        let tag_of = |account: &Value| parse_catalog(AdapterKind::Codex, account, &raw).account_tag;
        assert_ne!(tag_of(&other), Some(tag));
        assert_eq!(tag_of(&Value::Null), None);
        assert_eq!(codex.models.len(), 1);
        assert_eq!(
            codex.model("").unwrap().default_effort.as_deref(),
            Some("high")
        );
        let levels = codex.models[0].efforts.as_ref().unwrap();
        assert_eq!(levels[0].description, "More depth");
        assert_eq!(levels[1].value, "persistent");
        assert!(!serde_json::to_string(&codex).unwrap().contains("private"));
        assert!(!parse_catalog(AdapterKind::Codex, &Value::Null, &raw).signed_in);
        let claude = parse_catalog(
            AdapterKind::Claude,
            &json!({"apiProvider":"firstParty","subscriptionType":"max"}),
            &json!({"models":[{"value":"opus","resolvedModel":"claude-opus-5-5","supportedEffortLevels":["medium","max"]},{"value":"old","supportsEffort":false},{"value":"unknown"}]}),
        );
        assert!(claude.signed_in);
        assert!(claude.model("unknown").unwrap().efforts.is_none());
        assert_eq!(
            claude
                .model("claude-opus-5-5")
                .unwrap()
                .default_effort
                .as_deref(),
            Some("medium")
        );
        assert!(claude
            .model("old")
            .unwrap()
            .efforts
            .as_ref()
            .unwrap()
            .is_empty());
    }

    #[cfg(any(unix, windows))]
    #[tokio::test]
    async fn speed_probe_reads_initialization_only_and_handles_out_of_order_replies() {
        use crate::process::test_support::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let program = |name: &str, script: &str| {
            let path = dir.path().join(name);
            std::fs::write(&path, format!("#!/bin/sh\n{script}")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
            path.to_string_lossy().into_owned()
        };
        let claude = program(
            "claude",
            r#"
            case "$*" in *'--model opus'*'--settings {"fastMode":true}'*) ;; *) exit 1;; esac
            read -r init
            case "$init" in *'"subtype":"initialize"'*) ;; *) exit 1;; esac
            echo '{"type":"control_response","response":{"request_id":"1","response":{"fast_mode_state":"on","account":{"apiProvider":"firstParty","subscriptionType":"max"},"models":[{"value":"opus","supportsFastMode":true}]}}}'
        "#,
        );
        assert_eq!(
            check(AdapterKind::Claude, "opus", &claude).await,
            Some(true)
        );
        let codex = program(
            "codex",
            r#"
            test "$*" = 'app-server --stdio' || exit 1
            for method in initialize initialized account/read model/list; do
                read -r line
                case "$line" in *"$method"*) ;; *) exit 1;; esac
            done
            echo '{"id":2,"result":{"data":[{"model":"gpt","hidden":false,"serviceTiers":[{"id":"priority"}]}]}}'
            echo '{"id":1,"result":{"account":{"type":"chatgpt"},"requiresOpenaiAuth":true}}'
        "#,
        );
        assert_eq!(check(AdapterKind::Codex, "gpt", &codex).await, Some(true));
    }

    #[test]
    fn speed_requires_an_account_session_and_matching_available_model() {
        let mut claude = json!({
          "account":{"apiProvider":"firstParty","subscriptionType":"max"},
          "fast_mode_state":"on",
          "models":[{"value":"opus","resolvedModel":"claude-opus-5-5","supportsFastMode":true}]
        });
        assert!(claude_available(&claude, "opus"));
        assert!(claude_available(&claude, "claude-opus-5-5"));
        assert!(!claude_available(&claude, "sonnet"));
        claude["fast_mode_state"] = "cooldown".into();
        assert!(!claude_available(&claude, "opus"));
        claude["fast_mode_state"] = "on".into();
        claude["account"] = Value::Null;
        assert!(!claude_available(&claude, "opus"));

        let account = json!({"account":{"type":"chatgpt"},"requiresOpenaiAuth":true});
        let mut models = json!({"data":[{"model":"gpt-6.1-sol","hidden":false,"serviceTiers":[{"id":"priority"}]}]});
        assert!(codex_available(&account, &models, "gpt-6.1-sol"));
        assert!(!codex_available(&Value::Null, &models, "gpt-6.1-sol"));
        assert!(!codex_available(&account, &models, "unknown"));
        models["data"][0]["hidden"] = true.into();
        assert!(!codex_available(&account, &models, "gpt-6.1-sol"));
        models["data"][0]["hidden"] = false.into();
        models["data"][0]["serviceTiers"] = json!([]);
        assert!(!codex_available(&account, &models, "gpt-6.1-sol"));
        assert!(!valid_model("--help"));
        assert!(!valid_model("opus\n--model"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn opencode_lists_its_models_with_and_without_the_old_option() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let program = dir.path().join("opencode");
        let listed = "echo anthropic/one\necho Done\n";
        for (body, expected) in [
            (listed.to_string(), &["anthropic/one"][..]),
            (
                format!("if [ \"$2\" = --pure ]; then echo 'Unknown flag: --pure' >&2; exit 1; fi\n{listed}"),
                &["anthropic/one"][..],
            ),
            // Another problem is no reason to start the person's plugins.
            (
                format!("if [ \"$2\" = --pure ]; then echo 'Bad config' >&2; exit 1; fi\n{listed}"),
                &[][..],
            ),
        ] {
            std::fs::write(&program, format!("#!/bin/sh\n{body}")).unwrap();
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
            let catalog = listed_models(AdapterKind::OpenCode, program.to_str().unwrap()).await;
            let ids: Vec<&str> = catalog.models.iter().map(|m| m.id.as_str()).collect();
            assert_eq!(ids, expected, "{body}");
        }
    }
}
