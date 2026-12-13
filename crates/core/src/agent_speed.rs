//! On-demand speed checks. Ask the installed CLI about the signed-in account
//! and model, never start a turn. No profile arguments, account details or
//! model catalogs are forwarded to the UI or saved on disk by Orchevia.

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
async fn check(
    adapter: AdapterKind,
    model: &str,
    mut command: tokio::process::Command,
) -> Option<bool> {
    let requests = match adapter {
        AdapterKind::Claude => {
            command.args([
                "-p",
                "--safe-mode",
                "--no-session-persistence",
                "--output-format",
                "stream-json",
                "--verbose",
                "--input-format",
                "stream-json",
                "--model",
                model,
                "--tools",
                "",
                "--strict-mcp-config",
                "--mcp-config",
                r#"{"mcpServers":{}}"#,
            ]);
            command.args(AgentSpeed::Fast.arguments(adapter)?);
            r#"{"type":"control_request","request_id":"1","request":{"subtype":"initialize"}}
"#
        }
        AdapterKind::Codex => {
            command.args(["app-server", "--stdio"]);
            r#"{"id":0,"method":"initialize","params":{"clientInfo":{"name":"orchevia","title":"Orchevia","version":"1"}}}
{"method":"initialized","params":{}}
{"id":1,"method":"account/read","params":{"refreshToken":false}}
{"id":2,"method":"model/list","params":{"limit":100}}
"#
        }
        _ => return None,
    };
    command
        .env("PATH", crate::tools::child_path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    isolate_process_group(command.as_std_mut());
    let mut child = spawn_retrying(|| command.spawn()).ok()?;
    let _group = ProcessGroup::new(child.id());
    let mut input = child.stdin.take()?;
    let output = child.stdout.take()?.take(MAX_STREAM_BYTES as u64);
    input.write_all(requests.as_bytes()).await.ok()?;
    let mut lines = BufReader::new(output).lines();
    let (mut account, mut catalog) = (None, None);
    while let Some(line) = lines.next_line().await.ok()? {
        let event: Value = serde_json::from_str(&line).ok()?;
        if adapter == AdapterKind::Claude {
            if event["type"] == "control_response" && event["response"]["request_id"] == "1" {
                return Some(claude_available(&event["response"]["response"], model));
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
                return Some(codex_available(user, models, model));
            }
        }
    }
    None
}

pub async fn verify_agent_speed(adapter: AdapterKind, model: &str) -> Result<(), String> {
    if !adapter.supports_profile_controls() || !valid_model(model) {
        return Err(UNAVAILABLE.into());
    }
    let program = crate::tools::find_executable(adapter.default_executable()).ok_or(UNKNOWN)?;
    let command = tokio::process::Command::new(program);
    match tokio::time::timeout(Duration::from_secs(12), check(adapter, model, command)).await {
        Ok(Some(true)) => Ok(()),
        Ok(Some(false)) => Err(UNAVAILABLE.into()),
        _ => Err(UNKNOWN.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[cfg(unix)]
    #[tokio::test]
    async fn speed_probe_reads_initialization_only_and_handles_out_of_order_replies() {
        let mut claude = tokio::process::Command::new("sh");
        claude.args(["-c", r#"
            case "$*" in *'--model opus'*'--settings {"fastMode":true}'*) ;; *) exit 1;; esac
            read -r init
            case "$init" in *'"subtype":"initialize"'*) ;; *) exit 1;; esac
            echo '{"type":"control_response","response":{"request_id":"1","response":{"fast_mode_state":"on","account":{"apiProvider":"firstParty","subscriptionType":"max"},"models":[{"value":"opus","supportsFastMode":true}]}}}'
        "#, "claude"]);
        assert_eq!(check(AdapterKind::Claude, "opus", claude).await, Some(true));
        let mut codex = tokio::process::Command::new("sh");
        codex.args(["-c", r#"
            test "$*" = 'app-server --stdio' || exit 1
            for method in initialize initialized account/read model/list; do
                read -r line
                case "$line" in *"$method"*) ;; *) exit 1;; esac
            done
            echo '{"id":2,"result":{"data":[{"model":"gpt","hidden":false,"serviceTiers":[{"id":"priority"}]}]}}'
            echo '{"id":1,"result":{"account":{"type":"chatgpt"},"requiresOpenaiAuth":true}}'
        "#, "codex"]);
        assert_eq!(check(AdapterKind::Codex, "gpt", codex).await, Some(true));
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
}
