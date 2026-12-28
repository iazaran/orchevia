//! Which of its newer options the installed Codex takes.
//!
//! Since 0.180 Codex has `--effort` and `--service-tier`, and warns about the
//! settings (`-c`) that did the same before. An older one refuses the new
//! options. The program says itself which ones it takes: `codex exec --help` is
//! asked once for each program file, before a command that needs to know. A task
//! is never run to find out. Without an answer the command stays as it was.

use crate::agents::{AdapterKind, AgentProfile, AgentSpeed};
use crate::process::{run_command, CommandSpec};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant, SystemTime};

/// Mirrored by `CodexOptions` in `workflow.ts`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CodexOptions {
    pub effort: bool,
    pub service_tier: bool,
}

impl CodexOptions {
    pub(crate) fn thinking(self, level: &str) -> [String; 2] {
        match self.effort {
            true => ["--effort".into(), level.into()],
            false => ["-c".into(), format!("model_reasoning_effort=\"{level}\"")],
        }
    }

    /// Codex takes `--service-tier` only where a conversation begins. One that
    /// goes on (`resume`) keeps the setting, which it still takes there.
    pub(crate) fn speed(self, speed: AgentSpeed, goes_on: bool) -> [String; 2] {
        let tier = match speed {
            AgentSpeed::Normal => "default",
            AgentSpeed::Fast => "fast",
        };
        match self.service_tier && !goes_on {
            true => ["--service-tier".into(), tier.into()],
            false => ["-c".into(), format!("service_tier=\"{tier}\"")],
        }
    }

    /// An option has its own line there, with the value it takes. A sentence
    /// about another option can name it too.
    fn listed(help: &str) -> Self {
        let takes = |option: &str| {
            help.lines().any(|line| {
                let mut words = line.split_whitespace();
                words.next() == Some(option)
                    && words.next().is_some_and(|word| word.starts_with('<'))
            })
        };
        Self {
            effort: takes("--effort"),
            service_tier: takes("--service-tier"),
        }
    }
}

/// How long to wait for `codex exec --help`.
const PATIENCE: Duration = Duration::from_secs(5);
/// How long an answer holds that can change without the program file: the
/// starter of a version manager can start another Codex tomorrow, and a program
/// that did not answer now may do so then.
const FOR_NOW: Duration = Duration::from_secs(60);

/// A program file as it is now. Another version is another file, or a file with
/// another time or size.
#[derive(Debug, PartialEq, Eq, Hash)]
struct ProgramFile {
    path: PathBuf,
    changed: Option<SystemTime>,
    length: u64,
    /// Only for a starter, which can have another version for each folder.
    folder: Option<String>,
}

struct Known {
    options: CodexOptions,
    until: Option<Instant>,
}

#[derive(Default)]
struct Answers(Mutex<HashMap<ProgramFile, Arc<Mutex<Option<Known>>>>>);

fn open<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Answers {
    /// Two steps that begin together ask once: the second one waits.
    fn of(
        &self,
        program: &Path,
        folder: Option<&str>,
        ask: impl FnOnce() -> Option<CodexOptions>,
    ) -> CodexOptions {
        let starter = crate::tools::is_starter(program);
        let path = crate::paths::real(program).unwrap_or_else(|_| program.to_path_buf());
        let about = path.metadata().ok();
        let file = ProgramFile {
            changed: about.as_ref().and_then(|about| about.modified().ok()),
            length: about.as_ref().map_or(0, std::fs::Metadata::len),
            folder: folder.filter(|_| starter).map(str::to_string),
            path,
        };
        let known = Arc::clone(open(&self.0).entry(file).or_default());
        let mut known = open(&known);
        if let Some(known) = &*known {
            if known.until.is_none_or(|until| Instant::now() < until) {
                return known.options;
            }
        }
        let answer = ask();
        let options = answer.unwrap_or_default();
        *known = Some(Known {
            options,
            until: (starter || answer.is_none()).then(|| Instant::now() + FOR_NOW),
        });
        options
    }
}

fn answers() -> &'static Answers {
    static ANSWERS: OnceLock<Answers> = OnceLock::new();
    ANSWERS.get_or_init(Answers::default)
}

/// What the program says, or `None` when it did not say anything.
fn ask(program: &Path, folder: Option<&str>) -> Option<CodexOptions> {
    let question = CommandSpec {
        executable: program.to_string_lossy().into_owned(),
        args: vec!["exec".into(), "--help".into()],
        working_dir: folder.map(str::to_string),
        stdin: None,
    };
    let said = run_command(&question, Some(PATIENCE)).ok()?;
    (!said.timed_out && said.exit_code == Some(0)).then(|| CodexOptions::listed(&said.stdout))
}

pub(crate) fn of_program(program: &Path, folder: Option<&str>) -> CodexOptions {
    answers().of(program, folder, || ask(program, folder))
}

/// The Codex that this AI starts, when its command depends on the answer.
fn needed_by(profile: &AgentProfile) -> Option<PathBuf> {
    if profile.adapter != AdapterKind::Codex
        || (profile.effort.is_none() && profile.speed.is_none())
    {
        return None;
    }
    let program = profile.effective_executable();
    // A test must not ask the program, and the account, of whoever runs it.
    #[cfg(test)]
    if !program.contains(['/', '\\']) {
        return STANDS_IN.with_borrow(Clone::clone);
    }
    crate::tools::find_executable(&program)
}

#[cfg(test)]
thread_local! {
    static STANDS_IN: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
}

/// `build` as if the Codex that Orchevia finds by itself was this program.
#[cfg(test)]
pub(crate) fn standing_in<T>(program: &str, build: impl FnOnce() -> T) -> T {
    STANDS_IN.set(Some(program.into()));
    let built = build();
    STANDS_IN.set(None);
    built
}

/// What the Codex of this AI takes, for a command in `folder`. It can wait for
/// the program, so an async caller begins with [`look`].
pub(crate) fn of(profile: &AgentProfile, folder: Option<&str>) -> CodexOptions {
    match needed_by(profile) {
        // Without a folder nobody knows which one a starter will start.
        Some(program) if folder.is_some() || !crate::tools::is_starter(&program) => {
            of_program(&program, folder)
        }
        _ => CodexOptions::default(),
    }
}

/// Ask away from the async threads. The command that is built next for this AI
/// and the folder of its step has the answer.
pub async fn look(profile: &AgentProfile, node_working_dir: Option<&str>) {
    if needed_by(profile).is_none() {
        return;
    }
    let folder = profile.step_folder(node_working_dir);
    let profile = profile.clone();
    let _ = tokio::task::spawn_blocking(move || of(&profile, folder.as_deref())).await;
}

/// **Look again** asks every program anew.
pub fn forget() {
    open(&answers().0).clear();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::{build_agent_command, build_session_command, build_text_agent_command};
    use crate::process::test_support::PermissionsExt;

    /// The lines of Codex 0.166 and 0.180 that matter here.
    const OLD: &str = "Run Codex non-interactively

Options:
  -c, --config <key=value>
          Override a configuration value that would otherwise be loaded
      --enable <FEATURE>
          Enable a feature (repeatable)
  -m, --model <MODEL>
          Model the agent should use";
    const NEW: &str = "Run Codex non-interactively

Options:
  -c, --config <key=value>
          Deprecated. Override a legacy configuration key.
      --service-tier <TIER>
          Request a service tier for a new local prompt, fork, or review (e.g. fast or flex)
      --effort <LEVEL>
          Reasoning effort for the conversation (for example, high)
      --remote <ADDR>
          Connect to an existing app server. Use
          --model and --effort to update those defaults";

    #[test]
    fn only_an_option_with_its_own_line_counts() {
        let both = CodexOptions {
            effort: true,
            service_tier: true,
        };
        assert_eq!(CodexOptions::listed(NEW), both);
        assert_eq!(CodexOptions::listed(OLD), CodexOptions::default());
        // A sentence that names an option does not offer it.
        let named = NEW
            .replace("--effort <LEVEL>", "--thinking <LEVEL>")
            .replace("--model and --effort", "--effort and --model");
        assert_eq!(
            CodexOptions::listed(&named),
            CodexOptions {
                effort: false,
                ..both
            }
        );
        assert_eq!(CodexOptions::listed(""), CodexOptions::default());
    }

    /// A program that lists its options like Codex, refuses the ones that it
    /// does not list like Codex, and writes down every start.
    struct StandIn(tempfile::TempDir);

    impl StandIn {
        fn new(help: &str) -> Self {
            let new = Self(tempfile::tempdir().unwrap());
            new.becomes(help);
            new
        }

        fn becomes(&self, help: &str) {
            let refused = match help {
                NEW => "none",
                _ => "--effort|--service-tier",
            };
            let script = format!(
                "#!/bin/sh\ncd \"$(dirname \"$0\")\" || exit 1\necho \"$*\" >> started\n\
                 if [ \"$*\" = 'exec --help' ]; then\ncat <<'END'\n{help}\nEND\nexit\nfi\n\
                 for arg; do case \"$arg\" in {refused}) echo \"error: unexpected argument '$arg' found\" >&2; exit 2;; esac; done\n\
                 cat > /dev/null\necho '{{\"type\":\"turn.completed\"}}'\n"
            );
            self.write(&script);
        }

        fn write(&self, script: &str) {
            let program = self.0.path().join("codex");
            std::fs::write(&program, script).unwrap();
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        }

        fn started(&self) -> Vec<String> {
            let told = std::fs::read_to_string(self.0.path().join("started")).unwrap_or_default();
            told.lines().map(str::to_string).collect()
        }

        fn path(&self) -> PathBuf {
            self.0.path().join("codex")
        }

        fn profile(&self) -> AgentProfile {
            serde_json::from_value(serde_json::json!({
                "id": "writer", "name": "Writer", "adapter": "codex",
                "executable": self.path(), "effort": "high", "speed": "normal",
            }))
            .unwrap()
        }
    }

    const CONVERSATION: &str = "01a188ec-7181-7e11-8454-e3635dc14f67";

    #[test]
    fn a_new_codex_gets_its_options_and_an_old_one_the_settings_it_knows() {
        let old_thinking = ["-c", "model_reasoning_effort=\"high\""];
        let old_speed = ["-c", "service_tier=\"default\""];
        for (help, thinking, speed) in [
            (OLD, old_thinking, old_speed),
            (NEW, ["--effort", "high"], ["--service-tier", "default"]),
        ] {
            let codex = StandIn::new(help);
            let profile = codex.profile();
            let folder = codex.0.path().to_str();
            let commands = [
                build_agent_command(&profile, "Write", folder),
                build_text_agent_command(&profile, "Write", folder),
                build_session_command(&profile, "Write", folder, None),
                build_session_command(&profile, "Write", folder, Some(CONVERSATION)),
                crate::generation::generator_command(&profile, "Write", folder),
            ]
            .map(Result::unwrap);
            for command in &commands {
                let at = |pair: [&str; 2]| command.args.windows(2).position(|two| two == pair);
                let resumes = command.args.iter().position(|arg| arg == "resume");
                assert!(at(thinking).is_some(), "{:?}", command.args);
                // Codex refuses `--service-tier` for a conversation that goes on.
                let speed = if resumes.is_some() { old_speed } else { speed };
                assert!(at(speed).is_some(), "{:?}", command.args);
                if let Some(resumes) = resumes {
                    assert!(at(thinking) < Some(resumes) && at(speed) < Some(resumes));
                }
                let done = run_command(command, Some(Duration::from_secs(20))).unwrap();
                assert_eq!(done.exit_code, Some(0), "{}", done.stderr);
            }
            let started = codex.started();
            assert_eq!(started.len(), commands.len() + 1, "asked once: {started:?}");
            assert_eq!(started[0], "exec --help");
        }
    }

    #[test]
    fn nothing_is_asked_when_the_command_does_not_depend_on_it() {
        let codex = StandIn::new(NEW);
        let mut profile = codex.profile();
        (profile.effort, profile.speed) = (None, None);
        build_agent_command(&profile, "Write", None).unwrap();
        assert!(codex.started().is_empty());
        // Nor is the program of whoever runs the tests.
        let mut unnamed = codex.profile();
        unnamed.executable = None;
        assert_eq!(needed_by(&unnamed), None);
        let fast = {
            unnamed.model = Some("gpt-6.3-astra".into());
            unnamed.speed = Some(AgentSpeed::Fast);
            let program = codex.path().to_string_lossy().into_owned();
            standing_in(&program, || build_agent_command(&unnamed, "Write", None)).unwrap()
        };
        assert!(fast
            .args
            .windows(2)
            .any(|two| two == ["--service-tier", "fast"]));
    }

    #[test]
    fn another_version_is_asked_anew() {
        let codex = StandIn::new(OLD);
        assert_eq!(of_program(&codex.path(), None), CodexOptions::default());
        codex.becomes(NEW);
        assert!(of_program(&codex.path(), None).effort);
        assert!(of_program(&codex.path(), None).service_tier);
        assert_eq!(codex.started().len(), 2);
    }

    #[test]
    fn a_program_without_an_answer_keeps_the_old_settings_and_is_asked_later() {
        for script in [
            "echo 'error: unrecognized subcommand' >&2; exit 2",
            // Its words do not count when it failed.
            "echo '  --effort <LEVEL>'; exit 1",
        ] {
            let codex = StandIn::new(OLD);
            codex.write(&format!("#!/bin/sh\n{script}\n"));
            assert_eq!(of_program(&codex.path(), None), CodexOptions::default());
        }
        let (answers, codex) = (Answers::default(), StandIn::new(OLD));
        let program = codex.path();
        let mut asked = 0;
        let mut tell = |answer| {
            answers.of(&program, None, || {
                asked += 1;
                answer
            })
        };
        let new = CodexOptions::listed(NEW);
        assert_eq!(tell(None), CodexOptions::default());
        assert_eq!(tell(Some(new)), CodexOptions::default(), "not at once");
        for known in open(&answers.0).values() {
            open(known).as_mut().unwrap().until = Some(Instant::now());
        }
        assert_eq!(tell(Some(new)), new);
        assert_eq!(tell(None), new, "an answer holds");
        assert_eq!(asked, 2);
    }

    #[test]
    fn a_starter_of_a_version_manager_is_asked_for_its_folder() {
        let home = tempfile::tempdir().unwrap();
        let starter = home.path().join("shims").join("codex");
        std::fs::create_dir_all(starter.parent().unwrap()).unwrap();
        std::fs::write(&starter, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&starter, std::fs::Permissions::from_mode(0o755)).unwrap();
        let answers = Answers::default();
        let new = CodexOptions::listed(NEW);
        assert_eq!(answers.of(&starter, Some("/new"), || Some(new)), new);
        let old = answers.of(&starter, Some("/old"), || Some(CodexOptions::default()));
        assert_eq!(old, CodexOptions::default());
        assert_eq!(answers.of(&starter, Some("/new"), || None), new);
        // Its answer is not for good.
        assert!(open(&answers.0).values().all(|known| open(known)
            .as_ref()
            .unwrap()
            .until
            .is_some()));
        // Without a folder the version is a guess, so nothing new is sent.
        let mut profile = StandIn::new(NEW).profile();
        profile.executable = Some(starter.to_string_lossy().into_owned());
        assert_eq!(of(&profile, None), CodexOptions::default());
    }

    #[test]
    fn a_draft_asks_the_codex_of_the_project_where_it_runs() {
        let home = tempfile::tempdir().unwrap();
        let starter = home.path().join("shims").join("codex");
        std::fs::create_dir_all(starter.parent().unwrap()).unwrap();
        let script = "#!/bin/sh\n[ -f new ] && echo '  --effort <LEVEL>'\nexit 0\n";
        std::fs::write(&starter, script).unwrap();
        std::fs::set_permissions(&starter, std::fs::Permissions::from_mode(0o755)).unwrap();
        let (new, old) = (home.path().join("new"), home.path().join("old"));
        for folder in [&new, &old] {
            std::fs::create_dir(folder).unwrap();
        }
        std::fs::write(new.join("new"), "").unwrap();
        let mut profile = StandIn::new(NEW).profile();
        profile.executable = Some(starter.to_string_lossy().into_owned());
        for (own, project, takes) in [(&new, &old, false), (&old, &new, true)] {
            profile.working_dir_mode = crate::agents::WorkingDirMode::Profile;
            profile.working_dir = own.to_str().map(str::to_string);
            let folder = project.to_str();
            let command = crate::generation::generator_command(&profile, "Write", folder).unwrap();
            assert_eq!(command.working_dir.as_deref(), folder);
            let has = command.args.iter().any(|arg| arg == "--effort");
            assert_eq!(has, takes, "{:?}", command.args);
        }
    }
}
