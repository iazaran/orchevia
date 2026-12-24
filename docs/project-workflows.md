# Share workflows in a project folder

A team can keep its workflows next to its code. Each workflow is one file in
`.orchevia/workflows` inside the project:

```text
my-project/
  .orchevia/
    workflows/
      release-notes.json
      weekly-check.json
```

Commit the files like any other file. They are Orchevia Simple JSON, the same
format as **Import / Export**, described in
[workflow-schema.md](./workflow-schema.md#simple-workflow-documents).

These files hold the workflow only. To give somebody a workflow with made-up examples to try, use
[Share with examples](./share-a-routine.md).

## Save a workflow to the project

Open the workflow and choose **More → Save to project folder…**. Choose the folder
and a file name, read the preview and choose **Save file**. Orchevia remembers the
file for the next time.

- The same workflow always gives the same text, so Git shows only what you changed.
- The project folder is saved as `.` and a folder in it as `./docs`, so the file
  works on every computer.
- Where the steps are on the canvas is not part of the file.
- A step **Run a workflow** names the file of that workflow, such as `./triage.json`.
  Save both to the same project. Orchevia tells you when the other one has no file there
  yet.
- Orchevia warns you when the file seems to contain a key or names folders of your
  computer. Correct this before you share the file.

## Open a workflow from the project

Choose **More → Open from a project folder…** and choose the project. Each file has a
state:

| State                 | Meaning                                       | What you can do                                     |
| --------------------- | --------------------------------------------- | --------------------------------------------------- |
| New                   | You do not have this workflow                 | **Review**, then **Create workflow**                |
| Same as yours         | Nothing to do                                 | **Open**                                            |
| Changed in the folder | Somebody changed the file, for example in Git | **Review**, then **Use newer version**              |
| Changed here          | You changed the workflow in Orchevia          | **Open**, then **Save to project folder…**          |
| Changed in both       | Both changed since they were last the same    | **Use newer version** or **Keep mine as a copy**    |
| Cannot open           | The file is not a correct workflow            | Read the reason, correct the file and open it again |

Orchevia never replaces your workflow or the file without asking. **Keep mine as a
copy** also saves your version as a separate workflow. When the file or the workflow
changes while you read it, Orchevia changes nothing and shows you the new version. The
version that you replace stays in **History**.

Orchevia looks at the folder only when you open it. A `git pull` changes nothing in
your workflows, and schedules keep the version that you have.

When a step runs another file of the project, open that file too, in any order. Orchevia
connects the two. Until then, the step says which file it needs.

Each person has their own AI helpers. A step finds a helper by its name or its role,
and Orchevia offers to create the missing ones. When you save, the steps that you did
not change keep the helper names that are in the file.

## Run a file without importing it

```sh
orchevia run --file .orchevia/workflows/weekly-check.json
```

The first time, the command does not run the file. It shows the steps, what they can
do and a code for this version of the file, and ends with exit code 4. Read the file,
then run the command again with that code:

```sh
orchevia run --file .orchevia/workflows/weekly-check.json --trust=3f9a1c07be52d8464b7ce0d1a92f5e38
```

The code belongs to the text that you were shown. When the file changed in the
meantime, the command refuses and shows the new version.

Orchevia remembers your answer for exactly this text of exactly this file. When the
file changes, for example after a `git pull`, it asks again. Importing the file or
saving it from the app counts as trust too, because you saw it there.

- **In CI**, pass `--trust` without a code. It means: trust whatever is in the file
  now. Run only files that were reviewed, for example from a protected branch. Do not
  do this for pull requests from people you do not know.
- When a step runs another file, such as `./triage.json`, the command shows that one
  too, and your trust is for all of them together. A change of any of them asks again.
  The files come from the folder itself, also when you imported them before. A step that
  runs a workflow which is only in Orchevia is refused: its content is not in the files.
- Trust is for the workflow file. Orchevia does not look into scripts that the
  workflow starts, such as `make check`. Those can change without a question.
- `.` means the project folder. For a file that is not in `.orchevia/workflows`, it means
  the folder of the file.
- The run appears in **Runs** with the path of its file. The workflow does not appear
  in your list.
- AI steps use your own helpers with their permissions.

[Run workflows from the terminal](./command-line.md) has the other options.

## Limits

- Orchevia reads and writes only files that are directly in `.orchevia/workflows` and end in
  `.json`. It does not follow links there, and `orchevia run --file` refuses a link too.
  This does not protect against another program of yours that swaps the folder at that
  very moment.
- It shows the first 200 files. A file may have up to 5 MB.
- A browser that you connected to this computer cannot open or save project files.
