//! Packs the texts that the core itself can send to people, in the languages of
//! the app: `src/languages/` holds one list for the pages and the core.
use serde_json::{Map, Value};
use std::collections::BTreeSet;
use std::error::Error;
use std::io::Write;
use std::path::{Path, PathBuf};

const LANGUAGES: [&str; 4] = ["fr", "nl", "de", "es"];
/// An assistant makes its workflows here, with names in the language of the person.
const MADE_HERE: [&str; 2] = ["src/lib/assistants.json", "src/lib/builtin-templates.json"];

fn read(path: &Path) -> Result<Map<String, Value>, Box<dyn Error>> {
    println!("cargo:rerun-if-changed={}", path.display());
    let text =
        std::fs::read_to_string(path).map_err(|error| format!("{}: {error}", path.display()))?;
    Ok(serde_json::from_str(&text)?)
}

fn pack(path: &Path, list: &Map<String, Value>) -> Result<(), Box<dyn Error>> {
    let file = std::fs::File::create(path)?;
    let mut packed = flate2::write::GzEncoder::new(file, flate2::Compression::best());
    packed.write_all(serde_json::to_string(list)?.as_bytes())?;
    packed.finish()?;
    Ok(())
}

fn main() -> Result<(), Box<dyn Error>> {
    println!("cargo:rerun-if-changed=build.rs");
    let root = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR")?);
    let lists = root.join("../../src/languages");
    let out = PathBuf::from(std::env::var("OUT_DIR")?);
    // The texts of the pages alone are never said by the core.
    let messages = read(&lists.join("messages.json"))?;
    let own: BTreeSet<&String> = messages
        .iter()
        .filter(|(_, about)| {
            about["in"].as_array().is_some_and(|files| {
                files
                    .iter()
                    .filter_map(|file| file.as_str())
                    .any(|file| file.ends_with(".rs") || MADE_HERE.contains(&file))
            })
        })
        .map(|(message, _)| message)
        .collect();
    // Which numbers of a message hold a name: `{ "message": [0] }`.
    let names: Map<String, Value> = messages
        .iter()
        .filter(|(message, _)| own.contains(message))
        .filter_map(|(message, about)| Some((message.clone(), about.get("names")?.clone())))
        .collect();
    pack(&out.join("names.json.gz"), &names)?;
    for language in LANGUAGES {
        let words: Map<String, Value> = read(&lists.join(format!("{language}.json")))?
            .into_iter()
            .filter(|(message, _)| own.contains(message))
            .collect();
        pack(&out.join(format!("{language}.json.gz")), &words)?;
    }
    Ok(())
}
