use super::*;

fn read(description: &Value) -> Service {
    read_service(description, "https://help.example.com/openapi.json").unwrap()
}

#[test]
fn everything_that_comes_with_the_app_is_a_good_form() {
    let known: Vec<Known> = serde_json::from_str(KNOWN).unwrap();
    assert!(known.len() > 20);
    assert_eq!(serde_json::from_str::<Vec<Value>>(READY).unwrap().len(), 13);
    let mut names = HashSet::new();
    let signs = |sign: &SignIn| ["bearer", "basic", "header", "query"].contains(&&*sign.kind);
    for item in &known {
        assert!(names.insert(item.name.to_lowercase()), "{}", item.name);
        assert!(item.source.starts_with("https://"), "{}", item.name);
        let sign_in = item.sign_in.as_ref();
        assert!(sign_in.is_none_or(|s| s.kind == "none" || signs(s)));
    }
    for item in own() {
        let service = read_service(&item, &inside(&item)).unwrap();
        let name = &service.name;
        assert!(names.insert(name.to_lowercase()), "{name}");
        assert_eq!(
            service.site.sign_in.is_some(),
            item["security"].is_array(),
            "{name}"
        );
        assert_eq!(
            service.key_help.is_empty(),
            service.site.sign_in.is_none(),
            "{name}"
        );
        assert!(service.site.sign_in.iter().all(signs), "{name}");
        assert!(service.site.base.starts_with("https://") || service.site.base.starts_with('{'));
        for action in &service.actions {
            assert!(!action.about.is_empty(), "{name}: {}", action.name);
            assert!(action.note.is_none());
            for field in &action.fields {
                let about = format!("{name}: {} {}", action.name, field.label);
                // A needed text says what goes in.
                assert!(!field.help.is_empty(), "{about}");
                if field.kind == FieldKind::Json {
                    let example = serde_json::from_str::<Value>(&field.example);
                    assert!(example.is_ok(), "{about}: {}", field.example);
                }
            }
            for part in action.path.split('{').skip(1) {
                let part = part.split('}').next().unwrap();
                let fits = |f: &Field| f.place == Place::Path && f.path == [part];
                assert!(action.fields.iter().any(fits), "{name}: {part}");
            }
        }
    }
    let free = free_actions();
    assert!(!free.contains("=&") && !free.contains("=\n") && !free.contains("?\n"));
    assert!(free.contains("Find a place: https://geocoding-api.open-meteo.com/v1/search?name="));
    assert!(
        free.lines().count() > 14 && free.len() < 4000,
        "{}",
        free.len()
    );
}

#[test]
fn a_description_becomes_forms() {
    let service = read(&serde_json::json!({
        "openapi": "3.1.0",
        "info": {"title": "Tasks", "description": "Your **tasks**, see [help](https://x)."},
        "servers": [
            {"url": "https://sandbox.example.com"},
            {"url": "https://{team}.example.com/v2/", "variables": {"team": {"default": "main"}}}
        ],
        "security": [{"login": []}, {"token": []}],
        "components": {
            "securitySchemes": {
                "login": {"type": "oauth2"},
                "token": {"type": "apiKey", "in": "header", "name": "X-Token"}
            },
            "schemas": {
                "Task": {"allOf": [
                    {"type": "object", "required": ["title"], "properties": {
                        "id": {"type": "string", "readOnly": true},
                        "title": {"type": "string", "example": "Buy {{thing}}"},
                        "dueDate": {"type": ["string", "null"]}
                    }},
                    {"type": "object", "properties": {
                        "place": {"type": "object", "required": ["city"], "properties": {
                            "city": {"type": "string"},
                            "door": {"type": "integer"}
                        }},
                        "tags": {"type": "array", "items": {"type": "string"}},
                        "parts": {"type": "array", "items": {"$ref": "#/components/schemas/Task"}},
                        "done": {"type": "boolean"}
                    }}
                ]}
            }
        },
        "paths": {
            "/tasks/{id}": {
                "parameters": [{"name": "id", "in": "path", "required": true, "schema": {"type": "string"}}],
                "get": {"summary": "Get a task.", "tags": ["task_list"]},
                "put": {
                    "operationId": "changeTask",
                    "parameters": [
                        {"name": "Accept", "in": "header", "schema": {"type": "string"}},
                        {"name": "X-Version", "in": "header", "required": true, "schema": {"type": "string", "enum": ["7"]}},
                        {"name": "how", "in": "query", "schema": {"type": "string", "enum": ["now", "later"], "default": "now"}}
                    ],
                    "requestBody": {"required": true, "content": {"application/json": {"schema": {"$ref": "#/components/schemas/Task"}}}}
                },
                "delete": {"deprecated": true}
            },
            "/files": {"post": {"summary": "Add a file", "requestBody": {"content": {"multipart/form-data": {}}}}}
        }
    }));
    assert_eq!(service.about, "Your tasks, see help.");
    assert_eq!(service.site.base, "https://{team}.example.com/v2");
    assert_eq!(service.site.server[0].preset, "main");
    let sign_in = service.site.sign_in.unwrap();
    assert_eq!((&*sign_in.kind, &*sign_in.name), ("header", "X-Token"));
    let names: Vec<_> = service.actions.iter().map(|a| a.name.as_str()).collect();
    assert_eq!(names, ["Add a file", "Get a task", "Change task"]);
    assert!(service.actions[0].note.is_some());
    assert_eq!(service.actions[1].group, "Task list");
    let fields: Vec<_> = service.actions[2]
        .fields
        .iter()
        .map(|f| (f.path.join("."), f.kind, f.required, f.preset.as_str()))
        .collect();
    let field = |name: &str, kind, needed, preset| (name.to_string(), kind, needed, preset);
    assert_eq!(
        fields,
        [
            field("X-Version", FieldKind::Text, true, "7"),
            field("id", FieldKind::Text, true, ""),
            field("title", FieldKind::Text, true, ""),
            field("how", FieldKind::Text, false, ""),
            field("dueDate", FieldKind::Text, false, ""),
            field("done", FieldKind::YesNo, false, ""),
            field("parts", FieldKind::Json, false, ""),
            field("place.city", FieldKind::Text, false, ""),
            field("place.door", FieldKind::Number, false, ""),
            field("tags", FieldKind::List, false, ""),
        ]
    );
    // It would be a variable here.
    assert_eq!(service.actions[2].fields[2].example, "");
}

#[test]
fn yaml_reads_like_json() {
    let text = "openapi: 3.0.0\npaths:\n  /a:\n    get:\n      responses:\n        200: {description: ok}\n      x-most: 99999999999999999999999999\n      x-half: 1.5\n      x-none: ~\n";
    let value = parse(text).unwrap();
    let get = &value["paths"]["/a"]["get"];
    assert_eq!(get["responses"]["200"]["description"], "ok");
    assert!(get["x-most"].as_f64().unwrap() > 1e25);
    assert_eq!(
        (&get["x-half"], &get["x-none"]),
        (&Value::from(1.5), &Value::Null)
    );
    assert!(parse("just: text").is_none() && parse("<html>").is_none());
}

#[tokio::test]
async fn a_search_needs_no_connection_for_what_comes_with_the_app() {
    let folder = tempfile::tempdir().unwrap();
    // A directory from yesterday, so nothing is downloaded.
    let far = |name: &str, about: &str| ServiceInfo {
        name: name.into(),
        about: about.into(),
        source: format!("https://a.example/{name}"),
        origin: Origin::Directory,
        updated: "2024-01-01".into(),
    };
    let list = [
        far("Notion", "old"),
        far("Weatherbit", "weatherbit.io. Forecasts"),
    ];
    keep(&folder.path().join("directory.json"), &list);
    let names =
        |found: Vec<ServiceInfo>| -> Vec<String> { found.into_iter().map(|s| s.name).collect() };
    let all = find(folder.path(), " ").await.unwrap();
    assert_eq!(all[0].origin, Origin::Everyday);
    assert!(all.len() > 45);
    let found = names(find(folder.path(), "weather").await.unwrap());
    assert_eq!(found[0], "Weather");
    assert!(found.contains(&"Weatherbit".to_string()));
    // The better one hides the old one.
    assert_eq!(
        names(find(folder.path(), "NOTION").await.unwrap()),
        ["Notion"]
    );

    let source = "orchevia:wordpress";
    let found = look(folder.path(), source, "post").await.unwrap();
    assert!(found.service.actions.is_empty());
    assert_eq!(found.actions.len(), found.total);
    let write = found
        .actions
        .iter()
        .find(|a| a.name == "Write a post")
        .unwrap();
    assert!(write.sends);
    let form = action(folder.path(), source, &write.id, false)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(form.service.site.server[0].path, ["site"]);
    let status = form.action.fields.iter().find(|f| f.path == ["status"]);
    assert_eq!(status.unwrap().preset, "draft");
    assert!(action(folder.path(), source, "get /gone", false)
        .await
        .is_err());
    assert_eq!(form.service.site.base, "{site}/wp-json/wp/v2");
    // A workflow from somewhere else does not make the computer call anyone.
    let far = "https://unknown.example/openapi.json";
    assert_eq!(action(folder.path(), far, "get /", false).await, Ok(None));
}

#[test]
fn a_page_leads_to_its_description() {
    let base = reqwest::Url::parse("https://help.example.com/api/").unwrap();
    let page =
        r#"<a href="v2/openapi.yaml">x</a> <script>url = '/specs/swagger-main.json'</script>"#;
    let found: Vec<String> = links(page, &base).iter().map(|u| u.path().into()).collect();
    assert_eq!(
        found[..3],
        [
            "/api/v2/openapi.yaml",
            "/specs/swagger-main.json",
            "/openapi.json"
        ]
    );
}

#[test]
fn an_action_may_differ_from_its_service() {
    let service = read(&serde_json::json!({
        "openapi": "3.0.0",
        "servers": [{"url": "v1"}],
        "security": [{"token": []}],
        "components": {"securitySchemes": {"token": {"type": "http", "scheme": "bearer"}}},
        "paths": {
            "/a": {"get": {"summary": "Usual"}},
            "/b": {"get": {"summary": "Open", "security": []}},
            "/c": {"get": {"summary": "Elsewhere", "servers": [{"url": "https://files.example.com"}]}},
            "/{{d}}": {"get": {"summary": "A variable"}},
            "/e": {"post": {"summary": "A text", "requestBody": {"content": {"text/plain": {}}}}}
        }
    }));
    assert_eq!(service.site.base, "https://help.example.com/v1");
    let place = |at: usize| service.actions[at].place.as_ref();
    assert_eq!(service.actions.len(), 4);
    assert!(place(0).is_none() && place(3).is_none());
    assert!(place(1).unwrap().sign_in.is_none());
    assert_eq!(place(2).unwrap().base, "https://files.example.com");
    assert_eq!(service.actions[3].fields[0].place, Place::Text);
}

#[test]
fn a_small_description_cannot_grow_without_end() {
    // Each part has twenty fields that are the next part.
    let mut schemas = Map::new();
    for at in 0..12 {
        let next = format!("#/components/schemas/s{}", at + 1);
        let fields: Map<String, Value> = (0..20)
            .map(|n| (format!("f{n}"), serde_json::json!({"$ref": next})))
            .collect();
        let part = serde_json::json!({"$ref": next});
        schemas.insert(
            format!("s{at}"),
            serde_json::json!({"type": "object", "properties": fields, "allOf": [part, part], "required": ["f0", "f1"]}),
        );
    }
    let body = serde_json::json!({"content": {"application/json": {"schema": {"$ref": "#/components/schemas/s0"}}}});
    let paths: Map<String, Value> = (0..200)
        .map(|n| {
            (
                format!("/{n}"),
                serde_json::json!({"post": {"requestBody": body}}),
            )
        })
        .collect();
    let started = std::time::Instant::now();
    let service = read(&serde_json::json!({
        "openapi": "3.0.0",
        "servers": [{"url": "https://a.example"}],
        "components": {"schemas": schemas},
        "paths": paths
    }));
    assert!(service
        .actions
        .iter()
        .all(|a| a.fields.len() <= MOST_FIELDS));
    assert!(started.elapsed() < Duration::from_secs(20));
}

#[tokio::test]
async fn a_page_cannot_lead_into_the_own_network() {
    let error = download("http://127.0.0.1:9/openapi.json", 10, None)
        .await
        .unwrap_err();
    assert!(error.contains("your own network"), "{error}");
    let error = download("http://127.0.0.1:9/openapi.json", 10, Some("127.0.0.1"))
        .await
        .unwrap_err();
    assert!(error.contains("cannot be reached"), "{error}");
}

/// `cargo test real_descriptions -- --ignored` with `ORCHEVIA_SPECS` set to a
/// folder of downloaded descriptions shows what the reader makes of them.
#[test]
#[ignore = "needs downloaded descriptions"]
fn real_descriptions() {
    let folder = std::env::var("ORCHEVIA_SPECS").unwrap();
    for file in std::fs::read_dir(folder).unwrap().flatten() {
        let name = file.file_name().to_string_lossy().into_owned();
        let raw = std::fs::read_to_string(file.path()).unwrap_or_default();
        let started = std::time::Instant::now();
        if !raw.starts_with('{') {
            if let Err(error) = serde_saphyr::from_str::<Value>(&raw) {
                println!(
                    "!! {name}: {}",
                    error.to_string().chars().take(400).collect::<String>()
                );
            }
        }
        let Some(value) = parse(&raw) else {
            println!(
                "-- {name}: not a description ({} ms)",
                started.elapsed().as_millis()
            );
            continue;
        };
        let parsed = started.elapsed().as_millis();
        let service = match read_service(&value, "https://raw.githubusercontent.com/x") {
            Ok(service) => service,
            Err(error) => {
                println!("-- {name}: {error}");
                continue;
            }
        };
        let kept = serde_json::to_vec(&service).unwrap().len();
        println!(
            "== {name}: {} | {} | {:?} | {} actions | read {parsed} ms, all {} ms, kept {} KB",
            service.name,
            service.site.base,
            service.site.sign_in,
            service.actions.len(),
            started.elapsed().as_millis(),
            kept / 1000
        );
        for action in service
            .actions
            .iter()
            .filter(|a| a.method != Method::Get)
            .take(2)
        {
            println!("   {} [{}] {}", action.name, action.group, action.path);
            for field in action.fields.iter().take(6) {
                println!(
                    "      {:?} {} ({:?}{}) {:?} — {}",
                    field.place,
                    field.path.join("."),
                    field.kind,
                    if field.required { ", needed" } else { "" },
                    field.example,
                    field.help
                );
            }
        }
    }
}

/// The browser preview shows two of the services that come with the app.
/// `ORCHEVIA_WRITE=1 cargo test the_preview` writes the file again.
#[tokio::test]
async fn the_preview_shows_the_same_forms() {
    let folder = tempfile::tempdir().unwrap();
    let mut all = Vec::new();
    for source in ["orchevia:weather", "orchevia:wordpress"] {
        let infos = find(folder.path(), "").await.unwrap();
        let info = infos.into_iter().find(|info| info.source == source);
        let found = look(folder.path(), source, "").await.unwrap();
        let mut forms = Vec::new();
        for info in &found.actions {
            let form = action(folder.path(), source, &info.id, false)
                .await
                .unwrap()
                .unwrap();
            forms.push(form.action);
        }
        all.push(serde_json::json!({
            "info": info.unwrap(), "service": found.service, "infos": found.actions, "actions": forms
        }));
    }
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../src/lib/mock-services.json"
    );
    if std::env::var("ORCHEVIA_WRITE").is_ok() {
        std::fs::write(path, serde_json::to_string_pretty(&all).unwrap()).unwrap();
    }
    let kept: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(kept, all);
}
