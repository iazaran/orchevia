//! Lossless developer documents over the existing runtime workflow model.
use crate::{
    agents::{find_profile_by_name, role_from_profile_name, AgentProfile},
    workflow::*,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentSession {
    pub json: String,
    pub node_ids: HashMap<String, String>,
}
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeveloperWorkflow {
    pub version: u32,
    pub name: String,
    pub nodes: Vec<DeveloperNode>,
    pub edges: Vec<DeveloperEdge>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub inputs: Vec<WorkflowInput>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub defaults: Option<WorkflowDefaults>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limits: Option<crate::run_controls::WorkflowLimits>,
}
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeveloperNode {
    pub key: String,
    #[serde(rename = "type")]
    pub kind: NodeKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_name: Option<String>,
    #[serde(default)]
    pub config: Value,
}
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DeveloperEdge {
    pub from: String,
    pub to: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}
const CONFIG_KEYS: &[&str] = &[
    "executable",
    "args",
    "workingDir",
    "scriptFile",
    "message",
    "prompt",
    "sessionGroup",
    "sessionMaxTurns",
    "contextRefs",
    "contextMaxChars",
    "maxToolCalls",
    "maxSubagents",
    "requiredTools",
    "inputRefs",
    "timeoutSecs",
    "extendOnOutput",
    "retry",
    "maxVisits",
    "condition",
    "gitOp",
    "githubOp",
    "ticketKey",
    "mcpServerId",
    "mcpTool",
    "mcpArgs",
    "workflowId",
    "workflowInputs",
    "forEach",
    "onItemFailure",
    "http",
    "website",
    "appAction",
    "data",
    "waitSecs",
    "subject",
    "sendTo",
    "draft",
    "file",
    "publishes",
    "exact",
    "onlyReads",
    "staysLocal",
    "includeMemory",
    "askQuestions",
    "maxQuestionRounds",
    "unfinished",
    "checks",
    "secondOpinion",
    "language",
    "skipAiRules",
];
/// Whether a step can have this setting, also those that a document writes in
/// another place.
pub(crate) fn knows_setting(name: &str) -> bool {
    CONFIG_KEYS.contains(&name) || matches!(name, "agentProfileId" | "agentRole")
}

fn readable_key(node: &Node) -> String {
    if !node.id.starts_with("node-") && is_valid_input_name(&node.id) {
        return node.id.clone();
    }
    let label = node.label.as_deref().unwrap_or("step");
    let mut key = String::new();
    for c in label.chars() {
        if c.is_ascii_alphanumeric() {
            key.push(c.to_ascii_lowercase());
        } else if !key.ends_with('-') {
            key.push('-');
        }
    }
    // A key has at most 64 letters, also with `step-` before it and a number
    // after it.
    let key: String = key.trim_matches('-').chars().take(55).collect();
    if key.is_empty() {
        "step".into()
    } else if !key.starts_with(|c: char| c.is_ascii_alphabetic()) {
        format!("step-{key}")
    } else {
        key
    }
}
fn reference(text: &str, map: &HashMap<String, String>) -> Result<String, String> {
    if let Some(rest) = text.strip_prefix("node.") {
        let mut keys: Vec<_> = map.keys().collect();
        keys.sort_by_key(|k| std::cmp::Reverse(k.len()));
        for key in keys {
            if rest == key
                || rest
                    .strip_prefix(key.as_str())
                    .is_some_and(|tail| tail.starts_with('.'))
            {
                return Ok(format!("node.{}{}", map[key], &rest[key.len()..]));
            }
        }
        return Err(format!(
            "Unknown node reference '{text}'. Update references when renaming keys."
        ));
    }
    Ok(text.into())
}
fn rewrite(value: &mut Value, map: &HashMap<String, String>) -> Result<(), String> {
    match value {
        Value::String(s) => {
            let mut out = String::new();
            let mut start = 0;
            while let Some(offset) = s[start..].find("{{") {
                let at = start + offset;
                out.push_str(&s[start..at]);
                if at > 0 && s.as_bytes()[at - 1] == b'\\' {
                    out.push_str("{{");
                    start = at + 2;
                    continue;
                }
                let Some(end) = s[at + 2..].find("}}") else {
                    out.push_str(&s[at..]);
                    start = s.len();
                    break;
                };
                let end = at + 2 + end;
                let token = &s[at + 2..end];
                out.push_str("{{");
                let trimmed = token.trim();
                let leading = token.len() - token.trim_start().len();
                let trailing = token.trim_end().len();
                out.push_str(&token[..leading]);
                out.push_str(&reference(trimmed, map)?);
                if !trimmed.is_empty() {
                    out.push_str(&token[trailing..]);
                }
                out.push_str("}}");
                start = end + 2;
            }
            out.push_str(&s[start..]);
            *s = out;
        }
        Value::Array(values) => {
            for item in values {
                rewrite(item, map)?;
            }
        }
        Value::Object(values) => {
            for item in values.values_mut() {
                rewrite(item, map)?;
            }
        }
        _ => {}
    };
    Ok(())
}
fn rewrite_config(value: &mut Value, map: &HashMap<String, String>) -> Result<(), String> {
    let object = value
        .as_object_mut()
        .ok_or("Node config must be an object.")?;
    let mut refs = object.remove("inputRefs");
    let mut context_refs = object.remove("contextRefs");
    let mut condition = object.remove("condition");
    rewrite(value, map)?;
    if let Some(refs) = refs.as_mut() {
        for item in refs.as_array_mut().ok_or("inputRefs must be an array.")? {
            let id = item.as_str().ok_or("inputRefs entries must be strings.")?;
            let mapped = map
                .get(id)
                .ok_or_else(|| format!("Unknown inputRefs node '{id}'."))?
                .clone();
            *item = Value::String(mapped);
        }
    }
    if let Some(refs) = context_refs.as_mut() {
        for item in refs.as_array_mut().ok_or("contextRefs must be an array.")? {
            let id = item
                .as_str()
                .ok_or("contextRefs entries must be strings.")?;
            *item = Value::String(
                map.get(id)
                    .ok_or_else(|| format!("Unknown contextRefs node '{id}'."))?
                    .clone(),
            );
        }
    }
    if let Some(clauses) = condition
        .as_mut()
        .and_then(|c| c.get_mut("clauses"))
        .and_then(Value::as_array_mut)
    {
        for clause in clauses {
            // Runtime conditions look up the left side; their right side is a literal.
            if let Some(Value::String(text)) = clause.get_mut("left") {
                if text.starts_with("node.") {
                    *text = reference(text, map)?;
                }
            }
        }
    }
    if let Some(object) = value.as_object_mut() {
        if let Some(refs) = refs {
            object.insert("inputRefs".into(), refs);
        }
        if let Some(refs) = context_refs {
            object.insert("contextRefs".into(), refs);
        }
        if let Some(condition) = condition {
            object.insert("condition".into(), condition);
        }
    }
    Ok(())
}
pub fn remap_config_references(
    config: &mut NodeConfig,
    map: &HashMap<String, String>,
) -> Result<(), String> {
    let mut value = serde_json::to_value(&*config).map_err(|e| e.to_string())?;
    rewrite_config(&mut value, map)?;
    *config = serde_json::from_value(value).map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod context_contract_tests {
    use super::*;

    #[test]
    fn invalid_cost_controls_have_actionable_validation_codes() {
        let wf: Workflow = serde_json::from_value(serde_json::json!({
            "schemaVersion":6,"id":"w","name":"W","nodes":[
                {"id":"s","type":"start","position":{"x":0,"y":0},"config":{}},
                {"id":"a","type":"agent","position":{"x":0,"y":0},"config":{
                    "agentProfileId":"p","prompt":"Work","sessionGroup":"","sessionMaxTurns":0,
                    "contextRefs":["missing","missing","a"],"contextMaxChars":0}},
                {"id":"e","type":"end","position":{"x":0,"y":0},"config":{}}
            ],"edges":[{"id":"1","source":"s","target":"a"},{"id":"2","source":"a","target":"e"}]
        }))
        .unwrap();
        let codes: Vec<_> = crate::workflow::validate_workflow(&wf)
            .into_iter()
            .map(|i| i.code)
            .collect();
        for code in [
            "agent-session-group-invalid",
            "agent-session-turns-invalid",
            "agent-context-limit-invalid",
            "agent-context-ref-invalid",
        ] {
            assert!(codes.iter().any(|c| c == code), "{code}: {codes:?}");
        }
    }

    #[test]
    fn session_group_requires_namespaced_variables() {
        let mut wf = crate::workflow::sample_workflow();
        let id = wf.nodes[0].id.clone();
        wf.nodes[1].kind = crate::workflow::NodeKind::Agent;
        wf.nodes[1].config.agent_profile_id = Some("p".into());
        wf.nodes[1].config.prompt = Some("Work".into());
        wf.nodes[1].config.session_group = Some(format!("item-{{{{{id}}}}}"));
        assert!(crate::workflow::validate_workflow(&wf)
            .iter()
            .any(|i| i.code == "agent-session-variable-invalid"));
        wf.nodes[1].config.session_group = Some(format!("item-\\{{{{{id}}}}}"));
        assert!(!crate::workflow::validate_workflow(&wf)
            .iter()
            .any(|i| i.code == "agent-session-variable-invalid"));
    }

    #[test]
    fn cost_controls_survive_config_and_reference_remapping() {
        let mut config: NodeConfig = serde_json::from_value(serde_json::json!({
            "sessionGroup": "item-{{ node.old.output }}", "sessionMaxTurns": 3,
            "contextRefs": ["old"], "contextMaxChars": 1000
        }))
        .unwrap();
        remap_config_references(
            &mut config,
            &HashMap::from([("old".into(), "fresh".into())]),
        )
        .unwrap();
        let value = serde_json::to_value(config).unwrap();
        assert_eq!(value["sessionGroup"], "item-{{ node.fresh.output }}");
        assert_eq!(value["sessionMaxTurns"], 3);
        assert_eq!(value["contextRefs"], serde_json::json!(["fresh"]));
        assert_eq!(value["contextMaxChars"], 1000);
    }
}

pub fn export_document(
    workflow: &Workflow,
    profiles: &[AgentProfile],
) -> Result<DocumentSession, String> {
    let mut aliases = HashMap::new();
    let mut used = HashSet::new();
    for node in &workflow.nodes {
        let base = readable_key(node);
        let mut key = base.clone();
        let mut n = 2;
        while !used.insert(key.clone()) {
            key = format!("{base}-{n}");
            n += 1;
        }
        aliases.insert(node.id.clone(), key);
    }
    let mut nodes = Vec::new();
    for node in &workflow.nodes {
        let mut named = node.config.clone();
        for id in named.second_opinion.iter_mut().flat_map(|one| &mut one.by) {
            // Names work on another computer too.
            if let Some(profile) = profiles.iter().find(|profile| profile.id == *id) {
                id.clone_from(&profile.name);
            }
        }
        let mut config = serde_json::to_value(&named).map_err(|e| e.to_string())?;
        if let Some(object) = config.as_object_mut() {
            object.remove("agentProfileId");
            object.remove("agentRole");
            if object
                .get("args")
                .is_some_and(|v| v.as_array().is_some_and(Vec::is_empty))
            {
                object.remove("args");
            }
            if object.get("extendOnOutput") == Some(&Value::Bool(false)) {
                object.remove("extendOnOutput");
            }
        }
        rewrite_config(&mut config, &aliases)?;
        let profile = match node.config.agent_profile_id.as_ref() {
            Some(id) => Some(profiles.iter().find(|p| &p.id == id).ok_or_else(|| {
                format!(
                    "The AI '{id}' is not there. Add it in Settings → AI agents, or use Advanced JSON."
                )
            })?),
            None => None,
        };
        nodes.push(DeveloperNode {
            key: aliases[&node.id].clone(),
            kind: node.kind,
            label: node.label.clone(),
            role: node
                .config
                .agent_role
                .clone()
                .or_else(|| profile.and_then(|p| p.role.clone())),
            profile_name: profile.map(|p| p.name.clone()),
            config,
        });
    }
    let edges = workflow
        .edges
        .iter()
        .map(|e| {
            Ok(DeveloperEdge {
                from: aliases
                    .get(&e.source)
                    .ok_or("Edge source is missing")?
                    .clone(),
                to: aliases
                    .get(&e.target)
                    .ok_or("Edge target is missing")?
                    .clone(),
                label: e.label.clone(),
            })
        })
        .collect::<Result<Vec<_>, String>>()?;
    let document = DeveloperWorkflow {
        version: 1,
        name: workflow.name.clone(),
        nodes,
        edges,
        inputs: workflow.inputs.clone(),
        defaults: workflow.defaults.clone(),
        limits: workflow.limits.clone(),
    };
    Ok(DocumentSession {
        json: serde_json::to_string_pretty(&document).map_err(|e| e.to_string())?,
        node_ids: aliases.into_iter().map(|(id, key)| (key, id)).collect(),
    })
}
pub fn import_document(
    json: &str,
    base: Option<&Workflow>,
    node_ids: &HashMap<String, String>,
    profiles: &[AgentProfile],
    role_map: &HashMap<String, String>,
    workflow_id: &str,
) -> Result<Workflow, String> {
    let mut workflow = read_document(json, base, node_ids, profiles, role_map, workflow_id)?;
    crate::rehearsal::keep_marks(&mut workflow, base);
    crate::private_mode::keep_choice(&mut workflow, base);
    Ok(workflow)
}

fn read_document(
    json: &str,
    base: Option<&Workflow>,
    node_ids: &HashMap<String, String>,
    profiles: &[AgentProfile],
    role_map: &HashMap<String, String>,
    workflow_id: &str,
) -> Result<Workflow, String> {
    let value: Value =
        serde_json::from_str(json).map_err(|e| format!("Invalid workflow JSON: {e}"))?;
    if value.get("schemaVersion").is_some() {
        return Workflow::from_json(json).map_err(|e| e.to_string());
    }
    let document: DeveloperWorkflow =
        serde_json::from_value(value).map_err(|e| format!("Invalid developer workflow: {e}"))?;
    if document.version != 1 {
        return Err("Unsupported developer workflow version (expected 1).".into());
    }
    let mut ids = HashMap::new();
    let mut unique_ids = HashSet::new();
    for n in &document.nodes {
        if !is_valid_input_name(&n.key) {
            return Err(format!(
                "Invalid node key '{}'. Use letters, digits, _ or -, starting with a letter.",
                n.key
            ));
        }
        if ids.contains_key(&n.key) {
            return Err(format!("Duplicate node key '{}'.", n.key));
        }
        let id = node_ids
            .get(&n.key)
            .filter(|id| base.is_some_and(|wf| wf.nodes.iter().any(|n| &n.id == *id)))
            .cloned()
            .unwrap_or_else(|| n.key.clone());
        if !unique_ids.insert(id.clone()) {
            return Err("Node keys resolve to duplicate IDs.".into());
        }
        ids.insert(n.key.clone(), id);
    }
    let mut nodes = Vec::new();
    let max_y = base
        .map(|wf| wf.nodes.iter().map(|n| n.position.y).fold(0.0, f64::max))
        .unwrap_or(-100.0);
    let mut added = 0;
    for n in document.nodes {
        let mut config = n.config;
        let object = config.as_object().ok_or("Node config must be an object.")?;
        for key in object.keys() {
            if !CONFIG_KEYS.contains(&key.as_str()) {
                return Err(format!("Unknown config field '{key}'."));
            }
        }
        rewrite_config(&mut config, &ids)?;
        let mut config: NodeConfig =
            serde_json::from_value(config).map_err(|e| format!("Invalid node config: {e}"))?;
        if n.kind != NodeKind::Agent && (n.role.is_some() || n.profile_name.is_some()) {
            return Err("Profile/role selection is only valid on Agent nodes.".into());
        }
        for name in config.second_opinion.iter_mut().flat_map(|one| &mut one.by) {
            // One that this computer does not have stays, and the step says so.
            if let Some(id) = find_profile_by_name(name, profiles)? {
                *name = id;
            }
        }
        // A named helper wins. One this computer does not have falls back to
        // the step's role, or the role its name says (`Claude Code — Analyst`),
        // so a workflow from another computer or an older setup still opens.
        let named = match &n.profile_name {
            Some(name) => find_profile_by_name(name, profiles)?,
            None => None,
        };
        if let Some(id) = named {
            config.agent_profile_id = Some(id);
        } else {
            let role = n.role.clone().or_else(|| {
                n.profile_name
                    .as_deref()
                    .and_then(role_from_profile_name)
                    .map(str::to_string)
            });
            match (role, &n.profile_name) {
                (Some(role), _) => {
                    if !is_known_role(&role) {
                        return Err(format!("Unknown agent role '{role}'."));
                    }
                    if let Some(id) = role_map.get(&role) {
                        config.agent_profile_id = Some(id.clone());
                    } else {
                        config.agent_role = Some(role);
                    }
                }
                (None, Some(name)) => {
                    return Err(format!(
                        "No AI helper named '{name}', and the step has no role. Add the helper in Settings → AI agents, or give the step a \"role\"."
                    ));
                }
                (None, None) => {}
            }
        }
        let id = ids[&n.key].clone();
        let position = match base.and_then(|wf| wf.nodes.iter().find(|n| n.id == id)) {
            Some(old) => old.position,
            None => {
                added += 1;
                Position {
                    x: 80.0,
                    y: max_y + added as f64 * 180.0,
                }
            }
        };
        nodes.push(Node {
            id,
            kind: n.kind,
            position,
            config,
            label: n.label,
        });
    }
    let mut edges = Vec::new();
    let mut used = HashSet::new();
    for e in document.edges {
        let source = ids
            .get(&e.from)
            .ok_or_else(|| format!("Unknown edge source '{}'.", e.from))?
            .clone();
        let target = ids
            .get(&e.to)
            .ok_or_else(|| format!("Unknown edge target '{}'.", e.to))?
            .clone();
        let old = base.and_then(|wf| {
            wf.edges.iter().find(|old| {
                old.source == source
                    && old.target == target
                    && old.label == e.label
                    && !used.contains(&old.id)
            })
        });
        let id = old
            .map(|e| e.id.clone())
            .unwrap_or_else(|| format!("edge-{}", uuid::Uuid::new_v4().simple()));
        used.insert(id.clone());
        edges.push(Edge {
            id,
            source,
            target,
            label: e.label,
        });
    }
    Ok(Workflow {
        schema_version: CURRENT_SCHEMA_VERSION,
        id: base
            .map(|wf| wf.id.clone())
            .unwrap_or_else(|| workflow_id.into()),
        name: document.name,
        nodes,
        edges,
        inputs: document.inputs,
        defaults: document.defaults,
        limits: document.limits,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn every_supported_config_field_and_profile_round_trips() {
        let mut wf = crate::workflow::sample_workflow();
        let old_start = wf.nodes[0].id.clone();
        wf.nodes[0].id = "start".into();
        for edge in &mut wf.edges {
            if edge.source == old_start {
                edge.source = "start".into();
            }
        }
        let profile:AgentProfile=serde_json::from_value(serde_json::json!({"id":"p","name":"Exact reviewer","adapter":"codex","role":"deepReview"})).unwrap();
        let config:NodeConfig=serde_json::from_str(r##"{"executable":"sh","args":["-c","echo {{node.start.output}}"],"workingDir":"/tmp","scriptFile":"scripts/run.sh","message":"literal node.start.output","prompt":"Read {{node.start.output}}","inputRefs":["start"],"agentProfileId":"p","timeoutSecs":3600,"extendOnOutput":true,"retry":{"maxAttempts":3,"delayMs":10,"backoff":true},"maxVisits":2,"requiredTools":["mcp__jira","Bash(git status *)"],"condition":{"logic":"and","clauses":[{"left":"node.start.output","op":"equals","right":"yes"}]},"gitOp":{"op":"checkout","name":"branch","allowDirty":true},"githubOp":{"op":"createPr","title":"Title","body":"Body","base":"main","head":"branch","draft":true},"ticketKey":"KEY-1","mcpServerId":"server","mcpTool":"tool","mcpArgs":{"query":"{{node.start.output}}"},"workflowId":"wf-2","workflowInputs":{"topic":"{{item}} {{node.start.output}}"},"forEach":"{{node.start.output}}","onItemFailure":"continue","waitSecs":60,"subject":"About {{node.start.output}}","sendTo":"inbox","draft":{"account":"{{node.start.output}}","replyTo":"{{node.start.output}}","all":true},"file":{"action":"save","path":"~/News/{{node.start.output}}.md","text":"{{node.start.output}}","replace":true},"http":{"method":"post","url":"https://api.example.com/{{node.start.output}}","query":[{"name":"q","value":"{{node.start.output}}"}],"headers":[{"name":"Accept","value":"application/json"}],"body":{"type":"json","text":"{\"a\":\"{{node.start.output}}\"}"},"auth":{"type":"bearer","key":"Shop"}},"website":{"exportId":"3f2504e0-4f89-11d3-9a0c-0305e82c3301","name":"Orders","shape":"json"},"appAction":{"app":"odoo","action":"find-customer","account":"Shop","fields":{"name":"{{node.start.output}}"}},"data":{"source":"{{node.start.output}}","read":"csv","changes":[{"op":"keep","field":"name","test":"contains","value":"{{node.start.output}}"},{"op":"text","template":"- {{item.name}}"}],"write":"lines"},"unfinished":"Choose the channel again."}"##).unwrap();
        let mut config = config;
        if let Some(file) = &mut config.file {
            file.records = serde_json::from_value(json!({"fields":[{"name":"Number","type":"text","key":true},{"name":"Amount","type":"amount","required":true,"min":"0","max":"10000"}],"decimals":"comma","dates":"dayFirst","ask":true})).unwrap();
        }
        for (i, kind) in [
            NodeKind::Start,
            NodeKind::Command,
            NodeKind::Approval,
            NodeKind::Agent,
            NodeKind::Condition,
            NodeKind::Git,
            NodeKind::GitHub,
            NodeKind::Ticket,
            NodeKind::Mcp,
            NodeKind::Workflow,
            NodeKind::Http,
            NodeKind::Data,
            NodeKind::Wait,
            NodeKind::Message,
            NodeKind::File,
            NodeKind::End,
        ]
        .iter()
        .enumerate()
        {
            let mut cfg = config.clone();
            if *kind != NodeKind::Agent {
                cfg.agent_profile_id = None;
            }
            wf.nodes.push(Node {
                id: format!("node-opaque-{i}"),
                kind: *kind,
                position: Position {
                    x: 30.0,
                    y: 44.0 + i as f64 * 120.0,
                },
                config: cfg,
                label: Some("Repeated label".into()),
            });
        }
        let exported = export_document(&wf, std::slice::from_ref(&profile)).unwrap();
        let decoded = import_document(
            &exported.json,
            Some(&wf),
            &exported.node_ids,
            &[profile],
            &HashMap::new(),
            &wf.id,
        )
        .unwrap();
        assert_eq!(decoded, wf);
    }
    #[test]
    fn condition_right_operands_remain_runtime_literals() {
        let mut config: NodeConfig = serde_json::from_value(json!({"condition":{"logic":"and","clauses":[{"left":"node.old.output","op":"equals","right":"node.old.output"},{"left":"node.old.output","op":"equals","right":"{{ node.missing.output }}"}]}})).unwrap();
        remap_config_references(
            &mut config,
            &HashMap::from([("old".into(), "fresh".into())]),
        )
        .unwrap();
        let clauses = config.condition.unwrap().clauses;
        assert_eq!(clauses[0].left, "node.fresh.output");
        assert_eq!(clauses[0].right, "node.old.output");
        assert_eq!(clauses[1].right, "{{ node.missing.output }}");
    }

    #[test]
    fn spaced_and_overlapping_references_preserve_escapes_and_literals() {
        let mut config: NodeConfig = serde_json::from_value(json!({"prompt":"{{ node.old.output }} {{node.old-long.output}} \\{{ node.old.output }} {{not-a-reference}}", "condition":{"logic":"and","clauses":[{"left":"node.old.output","op":"equals","right":"literal"}]}})).unwrap();
        let map = HashMap::from([
            ("old".into(), "fresh".into()),
            ("old-long".into(), "longer".into()),
        ]);
        remap_config_references(&mut config, &map).unwrap();
        assert_eq!(config.prompt.as_deref(), Some("{{ node.fresh.output }} {{node.longer.output}} \\{{ node.old.output }} {{not-a-reference}}"));
        assert_eq!(
            config.condition.as_ref().unwrap().clauses[0].left,
            "node.fresh.output"
        );
        config.prompt = Some("{{ node.missing.output }}".into());
        assert!(remap_config_references(&mut config, &map).is_err());
    }

    #[test]
    fn mcp_argument_keys_are_opaque_to_typed_reference_remapping() {
        let mut config: NodeConfig = serde_json::from_value(json!({"mcpArgs":{"left":"node.old.output","right":"literal","inputRefs":"literal","templated":"{{node.old.output}}"},"inputRefs":["old"]})).unwrap();
        remap_config_references(
            &mut config,
            &HashMap::from([("old".into(), "fresh".into())]),
        )
        .unwrap();
        assert_eq!(config.input_refs, vec!["fresh"]);
        let args = config.mcp_args.unwrap();
        assert_eq!(args["left"], "node.old.output");
        assert_eq!(args["inputRefs"], "literal");
        assert_eq!(args["templated"], "{{node.fresh.output}}");
    }

    #[test]
    fn native_shape_contract_rejects_malformed_values_and_normalizes_legacy_kinds() {
        for config in [
            json!({"args":42}),
            json!({"args":[42]}),
            json!({"executable":42}),
            json!({"retry":{"maxAttempts":"3"}}),
            json!({"timeoutSecs":-1}),
            json!({"condition":{"logic":["and"],"clauses":[]}}),
            json!({"condition":{"logic":"and","clauses":[{"left":1,"op":"equals","right":""}]}}),
            json!({"gitOp":{"op":"checkout","name":42}}),
            json!({"githubOp":{"op":"prFiles","number":"2"}}),
            json!({"mcpArgs":{"query":42}}),
        ] {
            let text = json!({"version":1,"name":"Shape","nodes":[{"key":"a","type":"command","config":config}],"edges":[]}).to_string();
            assert!(
                import_document(&text, None, &HashMap::new(), &[], &HashMap::new(), "wf").is_err()
            );
        }
        for extra in [
            json!({"inputs":[{"name":"testCommand","required":"yes"}]}),
            json!({"inputs":[{"name":"tone","options":"Friendly"}]}),
            json!({"inputs":[{"name":"tone","multiline":"yes"}]}),
            json!({"defaults":{"repoDir":2}}),
            json!({"edges":[{"from":"a","to":"a","label":2}]}),
        ] {
            let mut doc = json!({"version":1,"name":"Shape","nodes":[{"key":"a","type":"start","config":{}}],"edges":[]});
            doc.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            assert!(import_document(
                &doc.to_string(),
                None,
                &HashMap::new(),
                &[],
                &HashMap::new(),
                "wf"
            )
            .is_err());
        }
        let doc = json!({"version":1,"name":"Alias","nodes":[{"key":"a","type":"gitHub","config":{}}],"edges":[]});
        assert_eq!(
            import_document(
                &doc.to_string(),
                None,
                &HashMap::new(),
                &[],
                &HashMap::new(),
                "wf"
            )
            .unwrap()
            .nodes[0]
                .kind,
            NodeKind::GitHub
        );
        let raw = serde_json::to_value(crate::workflow::sample_workflow()).unwrap();
        let mut raw = raw;
        raw["nodes"][0]["type"] = json!("gitHub");
        assert_eq!(
            import_document(
                &raw.to_string(),
                None,
                &HashMap::new(),
                &[],
                &HashMap::new(),
                "wf"
            )
            .unwrap()
            .nodes[0]
                .kind,
            NodeKind::GitHub
        );
    }

    #[test]
    fn usage_allowance_imports_preserve_optional_null_and_unsigned_shapes() {
        let document = json!({
            "version": 1, "name": "Nullable limits",
            "limits": {"maxAgentAttempts": null, "maxToolCalls": null,
                "maxSubagents": null, "spendLimitUsd": null},
            "nodes": [{"key": "start", "type": "start",
                "config": {"maxToolCalls": null, "maxSubagents": null}}],
            "edges": []
        });
        let workflow = import_document(
            &document.to_string(),
            None,
            &HashMap::new(),
            &[],
            &HashMap::new(),
            "wf",
        )
        .unwrap();
        assert_eq!(workflow.limits, Some(Default::default()));
        assert_eq!(workflow.nodes[0].config.max_tool_calls, None);
        assert_eq!(workflow.nodes[0].config.max_subagents, None);
        let raw = serde_json::to_value(&workflow).unwrap();
        let imported = import_document(
            &raw.to_string(),
            None,
            &HashMap::new(),
            &[],
            &HashMap::new(),
            "wf",
        )
        .unwrap();
        assert_eq!(imported, workflow);
        for base in [document, raw] {
            for field in ["maxToolCalls", "maxSubagents"] {
                for value in [
                    json!("2"),
                    json!(true),
                    json!([]),
                    json!(-1),
                    json!(1.5),
                    json!(4294967296u64),
                ] {
                    let mut malformed = base.clone();
                    malformed["nodes"][0]["config"][field] = value;
                    assert!(import_document(
                        &malformed.to_string(),
                        None,
                        &HashMap::new(),
                        &[],
                        &HashMap::new(),
                        "wf",
                    )
                    .is_err());
                }
            }
        }
    }

    #[test]
    fn developer_github_kind_matches_typescript() {
        let mut wf = crate::workflow::sample_workflow();
        wf.nodes[1].kind = NodeKind::GitHub;
        let session = export_document(&wf, &[]).unwrap();
        assert!(session.json.contains("\"type\": \"github\""));
    }
    #[test]
    fn developer_document_round_trips_all_config() {
        let wf = crate::workflow::sample_workflow();
        let exported = export_document(&wf, &[]).unwrap();
        assert!(!exported.json.contains("position"));
        let decoded = import_document(
            &exported.json,
            Some(&wf),
            &exported.node_ids,
            &[],
            &HashMap::new(),
            &wf.id,
        )
        .unwrap();
        assert_eq!(decoded, wf);
    }
    #[test]
    fn a_long_name_that_starts_with_a_number_gives_a_key_that_can_be_read_again() {
        let mut wf = crate::workflow::sample_workflow();
        let long = "1. Read all the new mails of today and put them in a table for me please";
        let old = std::mem::replace(&mut wf.nodes[1].id, "node-0f3a9c1d".into());
        wf.nodes[1].label = Some(long.into());
        for edge in &mut wf.edges {
            for end in [&mut edge.source, &mut edge.target] {
                if *end == old {
                    *end = "node-0f3a9c1d".into();
                }
            }
        }
        // A second step with the same name gets a number after it.
        let mut twin = wf.nodes[1].clone();
        twin.id = "node-7e48269a".into();
        wf.nodes.push(twin);
        let exported = export_document(&wf, &[]).unwrap();
        for (key, id) in &exported.node_ids {
            assert!(is_valid_input_name(key), "{key} of {id}");
        }
        let decoded = import_document(
            &exported.json,
            Some(&wf),
            &exported.node_ids,
            &[],
            &HashMap::new(),
            &wf.id,
        )
        .unwrap();
        assert_eq!(decoded, wf);
    }
    #[test]
    fn a_helper_this_computer_lacks_falls_back_to_a_role() {
        let doc = |node: serde_json::Value| {
            json!({"version":1,"name":"Old","nodes":[
                {"key":"start","type":"start","config":{}},
                node,
                {"key":"end","type":"end","config":{}}
            ],"edges":[{"from":"start","to":"a"},{"from":"a","to":"end"}]})
            .to_string()
        };
        let import = |text: &str, roles: &HashMap<String, String>| {
            import_document(text, None, &HashMap::new(), &[], roles, "wf")
        };
        let agent = |wf: &Workflow| wf.nodes[1].config.clone();
        // The role its name says, when the step gives none.
        let named = doc(
            json!({"key":"a","type":"agent","profileName":"Claude Code — Analyst","config":{"prompt":"x"}}),
        );
        let wf = import(&named, &HashMap::new()).unwrap();
        assert_eq!(agent(&wf).agent_role.as_deref(), Some("analyst"));
        assert_eq!(agent(&wf).agent_profile_id, None);
        // The step's own role wins over the name, and maps through the role map.
        let both = doc(
            json!({"key":"a","type":"agent","profileName":"Claude Code — Analyst","role":"writer","config":{"prompt":"x"}}),
        );
        let roles = HashMap::from([("writer".to_string(), "p-writer".to_string())]);
        let wf = import(&both, &roles).unwrap();
        assert_eq!(agent(&wf).agent_profile_id.as_deref(), Some("p-writer"));
        assert_eq!(agent(&wf).agent_role, None);
        // A name that says no role, on a step without one, still explains itself.
        let unknown = doc(
            json!({"key":"a","type":"agent","profileName":"Reviewer bot","config":{"prompt":"x"}}),
        );
        let error = import(&unknown, &HashMap::new()).unwrap_err();
        assert!(
            error.contains("No AI helper named 'Reviewer bot'"),
            "{error}"
        );
    }

    #[test]
    fn rejects_duplicate_keys_unknown_fields_and_dangling_references() {
        for nodes in [
            json!([{"key":"a","type":"start","config":{"mystery":true}}]),
            json!([{"key":"a","type":"start","config":{}},{"key":"a","type":"end","config":{}}]),
            json!([{"key":"a","type":"command","config":{"executable":"echo","args":["{{node.missing.output}}"]}}]),
        ] {
            let text = json!({"version":1,"name":"Test","nodes":nodes,"edges":[]}).to_string();
            assert!(
                import_document(&text, None, &HashMap::new(), &[], &HashMap::new(), "wf").is_err()
            );
        }
    }
}
