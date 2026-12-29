//! Made-up examples that come with a template (v1.2.0). A workflow made from
//! it can be tested with them at once: the answers of the AI steps are in the
//! examples, so no AI is asked, and nothing is sent or changed.
//!
//! `src/lib/template-samples.json` has them. It is written by real runs of the
//! templates (`samples_tests.rs`), and shared with the browser preview.

use super::{builtin_templates, Template};
use crate::engine::Engine;
use crate::language::Language;
use crate::routine::{proof, Sample};
use crate::workflow::Workflow;
use crate::your_words::in_your_words;
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::sync::OnceLock;

fn all() -> &'static BTreeMap<String, Vec<Sample>> {
    static ALL: OnceLock<BTreeMap<String, Vec<Sample>>> = OnceLock::new();
    ALL.get_or_init(|| {
        let text = include_str!("../../../../src/lib/template-samples.json");
        serde_json::from_str(text).unwrap_or_default()
    })
}

/// The examples of a built-in template.
pub fn of(template_id: &str) -> &'static [Sample] {
    all().get(template_id).map_or(&[], Vec::as_slice)
}

/// The step of the workflow for each step of its template. `None` when the
/// workflow is no longer the one that the template made.
fn steps_of<'a>(
    template: &'a Template,
    workflow: &'a Workflow,
) -> Option<HashMap<&'a str, &'a str>> {
    let (old, new) = (&template.workflow.nodes, &workflow.nodes);
    let same = old.len() == new.len() && old.iter().zip(new).all(|(old, new)| old.kind == new.kind);
    same.then(|| {
        let pairs = old.iter().zip(new);
        pairs.map(|(old, new)| (&*old.id, &*new.id)).collect()
    })
}

/// The choices of a new workflow are in the language of the person, so an
/// example takes the one at the same place in the list.
fn chosen_here(sample: &mut Sample, template: &Workflow, workflow: &Workflow) {
    for asked in &template.inputs {
        let here = workflow.inputs.iter().find(|one| one.name == asked.name);
        let Some((here, given)) = here.zip(sample.inputs.get_mut(&asked.name)) else {
            continue;
        };
        let at = asked.options.iter().position(|one| one == given);
        if let Some(same) = at.and_then(|at| here.options.get(at)) {
            given.clone_from(same);
        }
    }
}

/// Give a workflow that a template just made the examples of that template.
/// One whose answer a check of this workflow refuses is left out: an assistant
/// has limits that its template does not have. Returns how many there are.
pub async fn add(engine: &Engine, workflow_id: &str, template_id: &str) -> Result<usize, String> {
    let db = engine.db();
    let say = |error: crate::db::DbError| error.to_string();
    let samples = of(template_id);
    if samples.is_empty() {
        return Ok(0);
    }
    let stored = db.get_workflow(workflow_id).map_err(say)?;
    let workflow = stored.ok_or("This workflow was deleted.")?.definition;
    let templates = builtin_templates();
    let template = templates.iter().find(|one| one.id == template_id);
    let steps = template.and_then(|template| steps_of(template, &workflow));
    let steps = steps.ok_or("This workflow is not the one that the template made any more.")?;
    let named = |id: &mut String| {
        if let Some(new) = steps.get(&**id) {
            *id = (*new).to_string();
        }
    };
    let mut added = 0;
    for sample in samples {
        let mut sample = sample.clone();
        if let Some(template) = template {
            chosen_here(&mut sample, &template.workflow, &workflow);
        }
        for answer in &mut sample.answers {
            named(&mut answer.step);
        }
        for act in &mut sample.expected.actions {
            named(&mut act.node_id);
        }
        let id = format!("example-{}", uuid::Uuid::new_v4().simple());
        let Some(mut example) = proof::example(&sample, &id, workflow_id) else {
            continue;
        };
        // Orchevia's own words in it are the ones of this person.
        example.language = Some(crate::language::Language::of(db).code().into());
        let mut example = db.save_example(example).map_err(say)?;
        // The answers belong to the questions that the steps ask here. The
        // person may have chosen another place for the messages, so the result
        // is the one of this workflow.
        if let Ok(gone) = engine.go_free(&workflow, &example, true).await {
            if !gone.broken.is_empty() {
                db.delete_example(&example.id).map_err(say)?;
                continue;
            }
            if gone.outcome.untested.is_empty() {
                example.expected = gone.outcome;
            }
            example.answers = gone.answers;
            db.save_example(example).map_err(say)?;
        }
        added += 1;
    }
    Ok(added)
}

/// The first example of a template, gone through.
#[derive(Debug, Serialize)]
pub struct Tried {
    /// What the example has in it, in a few words.
    pub name: String,
    /// The day on which it takes place.
    pub day: String,
    /// What each step of the template gave, by its id.
    pub results: BTreeMap<String, String>,
}

/// Go through the first example of a template, to show somebody what it does.
/// This happens apart from everything else on this computer: no workflow and no
/// run is saved, nothing is read, asked, sent or written.
pub async fn try_first(template_id: &str, language: Language) -> Result<Tried, String> {
    let templates = builtin_templates();
    let template = templates.iter().find(|one| one.id == template_id);
    let sample = of(template_id).first();
    let (template, sample) = (template.zip(sample)).ok_or("This template has no example.")?;
    let mut workflow = template.workflow.clone();
    in_your_words(&mut workflow, language);
    let mut sample = sample.clone();
    // Only this preview uses the built-in wording. A saved example or an
    // explicitly different value must stay exactly as the person wrote it.
    for (original, local) in template.workflow.inputs.iter().zip(&workflow.inputs) {
        let Some(given) = sample.inputs.get_mut(&original.name) else {
            continue;
        };
        if original.kind.is_none()
            && original.options.is_empty()
            && original.default.as_ref() == Some(given)
        {
            if let Some(words) = &local.default {
                given.clone_from(words);
            }
        }
    }
    chosen_here(&mut sample, &template.workflow, &workflow);
    sample.language = Some(language.code().into());
    let engine = proof::apart(&workflow)?;
    let example = proof::example(&sample, "example-1", &workflow.id);
    let example = example.ok_or("The day of this example is not a date.")?;
    let saved = engine.db().save_example(example.clone());
    saved.map_err(|error| error.to_string())?;
    let gone = engine.go_free(&workflow, &example, true).await;
    let gone = gone.map_err(crate::engine::plainly)?;
    if !gone.outcome.problem.is_empty() {
        return Err(gone.outcome.problem);
    }
    Ok(Tried {
        name: sample.name,
        day: sample.day,
        results: gone.results,
    })
}

#[cfg(all(test, unix))]
#[path = "samples_tests.rs"]
mod tests;
