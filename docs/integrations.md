# Git, GitHub, Ticket, and MCP integrations

Orchevia integrates with developer systems through tools you already
authenticated — never through Orchevia-owned credentials.

Choose from 144 MCP setups under **Settings → Apps** or add a server of your own.
Check which tools it offers before using one in a workflow.

## Priority order

1. **Local CLI** where practical (`git`, `gh`).
2. **MCP** where it provides a clean provider-neutral path (Jira tickets,
   generic tool calls).
3. Direct provider APIs: not used. If a future integration needs one, it gets
   an explicit design review first.

The other way around, Claude Desktop, Codex, Cursor and other apps can start your workflows:
[Use your workflows from other AIs](./use-from-other-ais.md).

## Git (`git` node)

Operations: status, diff summary, branch create/checkout, stage explicit
paths, commit staged, worktree add/remove/list, remotes. All arg-based, no
shell, no `--force`, no `reset --hard`, no `clean -fd`.

Safety rules enforced by the adapter (not just the UI):

- Dirty-checkout requires an explicit opt-in (and still never discards).
- Commits refuse empty staging; staging requires explicit paths (no implicit `-A`).
- Worktree paths must not exist yet; removal works **only on clean worktrees**
  and never on the main checkout — failed runs stay debuggable. A worktree also stays
  when it has commits that are on no branch, or a file that Git ignores and no tool makes
  again, such as a `.env` that is not the same as the one in the project. The step says which.
  A relative path is inside the repository (as git resolves it) and `~/` is your home folder.
- A commit may take 10 minutes, so that the project's own checks before a commit can finish.
- Branch names are validated; conflicts block branch creation.

## A worktree for each run (v1.1.0)

Press the start in **Steps**, or the background of the **Map**, and turn on **Let each run
work in its own copy** under **More settings**. It is off unless you choose it, create a workflow from the
**Ticket to Draft PR** template, or use a draft for work on code that turns it on.

- Each run works in its own folder:
  `<workspace>/Worktrees/<project>-<code>/<ticket or workflow>-<run>`. Your checkout
  does not change, and runs of the same workflow do not wait for each other.
- The folder starts at the project's last commit, without a branch. A
  **Branch create** step makes the branch there. Changes you have not committed are not
  in it, and neither are files that Git ignores, such as `node_modules` or `.env`. Add
  a step that installs what the run needs. The folders of submodules are empty. A step can
  fetch them with `git submodule update --init`.
- **Start from the newest state on the server** (v1.3.0), below that choice, starts the
  folder from what the server has right now instead. See
  [the next chapter](#start-from-the-newest-state-on-the-server-v130).
- Every step that works in the project folder, or in a folder inside it, uses the
  worktree. Folders elsewhere stay as they are. A **Read or save a file** step does the
  same, also when you wrote the whole path of a file in the project. A file that Git
  does not have is not in the worktree, and the step says so.
- Approvals, questions, limits and a restart of Orchevia change nothing: the run
  continues in the same folder. A recovery continues there too.
- After a run succeeds or is cancelled, Orchevia removes the folder only when nothing
  is uncommitted, every commit is on a branch, a tag or a remote, and no ignored file
  would be lost, apart from ones that tools make again, such as `node_modules` or
  `target`. A document, a finished package or a recording in a folder such as `dist`
  counts as lost. Otherwise it stays, and the run says why. A folder with fetched submodules
  always stays, because Git only removes it by force. Delete it yourself when you do not need it.
- A failed run keeps its folder. Remove it from the run's page once you do not need
  it. Orchevia never forces a removal and never deletes a branch.
- **Settings → Tools & folders** shows every folder that is still there. See
  [what runs left behind](#what-runs-left-behind-v130).
- A run that a **Run a workflow** step starts has its own worktree when its workflow
  has this setting. Otherwise it works in the worktree of the nearest run above that uses
  the same repository. See [Folders](./execution.md#running-another-workflow-v110).
- When such a run fails, it keeps its folder as long as you can recover the first run.
  Once the first run succeeds or is cancelled, the folder goes by the same rule as
  others.
- Deleting a run also removes the folders of the runs it started, by the same rule. The
  question before it names every folder that may stay.
- If the project folder is not in a Git repository, the run works in the project
  folder itself and says so. If the repository has no commit yet, or the workspace
  folder is inside a repository, the run does not start.
- An AI profile that always works in its own folder cannot work in the repository of
  such a workflow, because it would leave the worktree.

### Start from the newest state on the server (v1.3.0)

Without this choice, a run starts from the last commit that is on your computer, which can be
old. With it, Orchevia fetches first, right before the first step.

- It fetches the **Branch** of the workflow. Without one it takes the main branch of the
  server. It does so too when a **Branch create** step makes that branch, because the server
  does not have it yet.
- The server is the one that Git notes for that branch, else `origin`, else the only one
  that the project has.
- Your own branches, your files and what you have checked out stay as they are. In your
  repository only Git's note of that branch on the server changes, as with every
  `git fetch`.
- When several runs in the app need the same Git project, they take turns fetching.
  This also applies to linked worktrees. You can stop a waiting run. Other projects
  can fetch in parallel unless Git cannot tell Orchevia where it stores a project's
  objects. In that case, Orchevia runs that fetch on its own.
- Git signs in with what your computer has already, such as an SSH key or a saved password.
  It never asks for one, so a run that starts at night does not wait for you. An SSH key with a
  passphrase has to be in your SSH agent.
- When fetching fails, the run stops before its first step and says why. It never goes on
  with an old state. The same counts for a project without a server, and for a folder that is
  not a Git repository.
- Practice and test runs make no copy, so they fetch nothing. With **Nothing leaves this
  computer**, the start is refused.

### What runs left behind (v1.3.0)

**Settings → Tools & folders → What runs left behind** lists the folders of runs that are
still on your computer. For each one it shows the workflow, the project, the folder, how old it is,
its size, and whether it can go. Choose the ones that you do not need, then **Remove**. Orchevia asks
once more, because you cannot bring a folder back.

- **What is on the list.** Folders that a run in the history has, and folders with Orchevia's mark
  in Git's own data about them. The second kind is left when you delete a run whose folder
  had to stay. A folder that only has such a name, or a worktree that you made yourself, is never on it.
- **What stays, whatever you choose.** A folder with changes that are not committed, with commits
  that are on no branch, tag or remote, with files that Git ignores and that no tool makes
  again, with fetched submodules, or with a lock (`git worktree lock`). In a folder such as `build`, only files that
  tools are known to write may go, so an image or a JSON file of its own keeps the folder. So does the folder of a run that is going, waits for
  you, or failed and can still go on. The list says why. **Open folder** and **Open run** lead you
  there, and **Check again** looks once more after you saved the work.
- **What goes.** The folder and Git's own record of it, with the packages and other files that tools
  make again. Branches and commits stay in your project. Orchevia looks at everything again right
  before it removes a folder, and it never uses force. It never follows a link out of the folder.
- **Folders without a run.** When the run is not in the history any more, the folder stays until
  nothing has changed in Git there for 24 hours. Another Orchevia on this computer, for example with
  other data, may still use it.
- Orchevia stops counting the size of a very large folder and then says "more than". A browser
  that is paired with your computer does not show this list.

Copies for undoing changes are not on the list. They go
[by themselves](./execution.md#undo-file-changes). Results in the workspace folder are not
either: they are yours, and Orchevia never removes them.

## Worktree steps

Use these steps to manage a worktree yourself. A workflow that gives each run its own
worktree cannot have them (`git-worktree-managed`).

A workflow can `worktreeAdd` (named `wt-<branch>` by convention, stored wherever
you choose, e.g. `/tmp/orchevia-wt-*`), run agent implementation inside it, then
`worktreeRemove` on success. On failure the worktree is preserved with its
uncommitted state for inspection. It also stays, and the step says why, while it
holds a commit or a file that is nowhere else. Files in folders such as `build/`
count too, unless their names are those that build tools write. Tradeoff: worktrees share the object database
(fast, cheap) but run the same hooks/environment — review configuration before
executing untrusted branches.

## GitHub (`github` node, via `gh`)

Uses your authenticated `gh`. Detected states: installed / authenticated /
configured / unavailable / error (see **Settings → Tools & folders**). Operations: PR-for-branch,
list PRs, PR details/files/checks/comments, create PR (draft supported),
post comment, push the branch, ask for a review, wait for a review, and answer
its conversations. Tolerant `--json` parsing: unknown fields ignored.

**PR files:** the text names up to 300 changed files with their added and removed lines, and says
how many more there are. The data (`files`) has all that GitHub lists, at most 3,000, and `total` is
how many files the PR changes.

**PR checks:** use the installed CLI's supported `name`, `state`, and `bucket`
fields. Pending and failed checks are returned as data, including when `gh`
returns its pending/failed-check exit code. Authentication and network errors
remain errors. The normalized result preserves check names and states, with an
empty conclusion for pending checks and a lowercase terminal state otherwise.
Reading checks does not wait for CI, enforce an approval gate, or merge the PR;
route on the result explicitly when the workflow needs that decision.

**Wait for CI (`waitChecks`):** waits until CI finishes. With a PR number (or 0
and a `prNumber` run input) it reads the PR's checks; with no number it reads the
check runs and commit statuses (deploy previews and other services) on the
repository folder's current commit, so it works right after a push without a PR.
It asks every 15 seconds, waits two minutes for checks to appear, and waits up to
the step's timeout (an hour by default). It is done when two looks in a row find
no check pending and no Actions run on the commit still queued or running (`gh run
list --commit`; a token without Actions access gets a note and the checks alone).
A commit GitHub does not have is refused with "push it first"; a commit pushed only
with a tag counts as pushed. When the checkout holds newer commits than an open PR
shows (on the PR's branch, or detached), the step waits for GitHub to show them
and fails if it still has not after two minutes, instead of passing on the old
commit's checks. When a check fails the step fails, and its output lists the checks
and the end of each failed job's log (`gh run view --job <id> --log-failed`, up to
two jobs; a log longer than Orchevia reads says so): give it a failure edge to an
Agent step that reads `{{node.<id>.output}}`, fixes, commits and pushes, then wait
again in a bounded loop.

When GitHub cannot be read, because the network is away or the computer wakes up, this
step and the two other waits (**Run a workflow**, **Wait for a review**) ask again for
10 minutes before they fail. They fail after three looks when `gh` is not signed in or
GitHub does not have what they ask for.

**Push the branch (`pushBranch`):** pushes the current branch of the project
folder, or of the run's own worktree, and nothing else: no tags, no submodules and
never by force. It works with any Git server and does not need `gh`. A branch
without a place on the server gets one. The step stops with a message, and nothing
is pushed, when:

- a file is not in a commit yet;
- the branch has no commits of its own;
- the server has commits that the folder does not have;
- Git is set to push to several addresses at once;
- somebody made another commit, or chose another server, after your approval. Then you
  see it and are asked again;
- the branch is the main branch of the project, unless **Also when this is the main
  branch of the project** is on.

When the server has the newest commit already, the step says so and the run goes on.
So a loop also works when a round changed no code.

**Pull request of the three steps below:** the number in the step. With 0 it is the
`prNumber` run input, else the open pull request of the current branch. A pull request
of somebody else whose branch has the same name does not count, unless it has exactly the
commit of the folder.

**Ask for a review (`askReview`):** asks people and teams (`owner/team`). The names
can come from a value such as `{{input.reviewers}}`. A name that GitHub does not
know is an error that names it, and then nobody is asked. The step does not ask:

- the author of the pull request;
- who approved the newest commit;
- who reviewed it already. With **Ask those again who reviewed an older commit**,
  only a review of the newest commit counts;
- who still has an open request.

The result says who was asked, and who was not and why. When nobody is left, the
step succeeds. GitHub does not say that a team has reviewed, so a team is left out
only while its request is open.

**Wait for a review (`waitReview`):** waits until a person or a bot has reviewed the
newest commit of the pull request, up to the step's timeout (an hour by default).
Without a name anybody counts, except the author. A review of an older commit does
not count. Later steps can use:

| Value                         | Meaning                                                                   |
| ----------------------------- | ------------------------------------------------------------------------- |
| `{{node.<id>.decision}}`      | `approved`, `changesAsked`, `commented`, `none` or `notYet`               |
| `{{node.<id>.open}}`          | How many conversations are open                                           |
| `{{node.<id>.conversations}}` | The open ones as a JSON list: `id`, `file`, `line`, `who`, `text`, `link` |

The list works in **For each** of a workflow step, which takes at most 50 items.
`none` means that a bot is done and found nothing: it wrote no review, but its check
or commit status on the newest commit ended with success in two looks in a row at the
same commit. While
that check runs, the step waits, even when a review is there already. A check that
ends in another way, such as "Review rate limited", is not a review. This can be
wrong in two cases. A bot that leaves neither a review nor a check looks as if it
never came. A bot that reports success although it skipped the review looks as if it
found nothing; the output of the step has its words.

When the time is over, the step fails. With **Go on when no review comes in time** it
succeeds with `notYet`. A rehearsal looks once and does not wait.

**Answer conversations (`answerConversations`):** writes answers into the open
conversations of the pull request. **The answers** is a JSON list, usually from an AI
step that read `{{node.<id>.conversations}}`:

```json
[{ "id": "PRRT_example", "answer": "Fixed in the last commit.", "solved": true }]
```

With **Mark a conversation as solved when its answer says so**, `"solved": true` also
closes the conversation. An id that the pull request does not have stops the step
before anything is written. A conversation that was solved in the meantime is left
alone. An answer that you wrote there already with the same words is not written
again, also when a run continues after a lost reply. The result says so and does not
count it. The step stops when you began a
review on GitHub and did not send it, because GitHub would hide the answers in it.

A push, a request for a review and an answer cannot be undone from Orchevia. Each
one is in **Sent and changed**, and a rehearsal only shows it.

**Run a GitHub Actions workflow (`runWorkflow`):** starts a workflow with a
`workflow_dispatch` trigger (`gh workflow run <workflow> --ref=<ref> --raw-field=key=value`),
finds its run, waits for it, and with **Download artifacts to** saves its
artifacts into a folder of the repository (`gh run download`). Use it for builds
that need CI machines (mobile app builds, signed bundles), releases and store
uploads that run in Actions. The step publishes by default, so feedback is handled
first; put a Approval before it when it releases anything. A failed run
fails the step with its failed jobs and log end as output. Stopping the Orchevia
run stops waiting; the GitHub run keeps going.

**Issues as tickets:** `issueDetails` reads an issue (0: the `issueNumber` run
input) and fills `{{ticket.key}}` (`#7`), `{{ticket.title}}`,
`{{ticket.description}}`, `{{ticket.status}}` and `{{ticket.url}}`, as a Jira
Ticket step does. `listIssues` lists issues by state and label, and `commentIssue`
posts a comment (a publishing step).

**PR creation safety:** title/base/head are required in node config; the run
shows repository, branch/base, title, draft flag, and body preview in history.
Nothing pushes or comments unless the workflow explicitly contains that node.
A new local branch must be on the server first: put **Push the branch** before it.

## Tickets (`ticket` node, Jira or Shortcut over MCP)

Register an MCP server in **Settings → Apps** (choose a saved key there when it
needs one), then reference it with a key like `{{input.ticket}}`. The ticket is
normalized (`key`, `title`, `description`, `acceptanceCriteria`, `status`,
`url`, `labels`) into `ticket.*` prompt variables with a bounded context
(default 8000 chars). Non-Jira field layouts degrade gracefully (unknown
fields ignored, raw text kept as description).

The step reads with whichever ticket tool its server lists: `jira_get_issue`
(Jira) or `stories-get-by-id` (Shortcut), in one server session. A Shortcut key is
the story number, `sc-123` or the story's link
(`https://app.shortcut.com/<workspace>/story/123/…`); the ticket's key becomes
`sc-123`, its status the story's workflow state, its URL the story's link, and the
story's tasks its acceptance criteria. The result records `jira-mcp` or
`shortcut-mcp` as its source.

Shortcut's own server is hosted (`https://mcp.shortcut.com/mcp`) and signs in with
OAuth, so the **Shortcut** setup runs it through `mcp-remote`: the first connection
opens Shortcut sign-in in the browser, and the token is kept by `mcp-remote` (in
`~/.mcp-auth`), not by Orchevia. Run **Check this app** once to sign in before a run
needs the server. App tool steps on the same server can comment on a story
(`stories-create-comment`) or move it (`stories-update`).

No Jira credentials live in Orchevia: authenticate inside your MCP server setup.
For Orchevia's suggested `uvx mcp-atlassian` server, the Jira Cloud environment
variables are `JIRA_URL`, `JIRA_USERNAME`, and `JIRA_API_TOKEN`, as documented
by [mcp-atlassian](https://github.com/sooperset/mcp-atlassian/blob/main/docs/configuration.mdx).
`JIRA_BASE_URL` and `JIRA_EMAIL` may be used by a custom shell script, but
`mcp-atlassian` does not read them. A generated raw Command using those names
is a separate integration path. If Settings → Apps → **List tools** shows Jira
tools, use Ticket/MCP nodes and keep the working MCP configuration.

## Generic MCP (`mcp` node)

Call one configured tool with templated string arguments. Each invocation is
bounded (timeout + cancellation stop the server's process group), records server/tool
provenance, and treats tool-level `isError` as node failure. Disabled or
missing servers fail validation; imported workflows never auto-invoke.
Generation discovers enabled servers' tool names and required argument keys
before drafting; when discovery fails, the prompt asks for a setup gate
instead of a fabricated MCP method. Argument values are typed as text. Since 0.5.2 the
step lists the server's tools first and sends each value as the type the tool's input
schema asks for when it reads as one: `5` for a number, `true` for true/false,
`["a","b"]` or a single value for a list, `{"key": 1}` for an object. Properties the
schema allows as text, and values that do not read as the asked type, stay text. A
value with more lines is written with `|` at the start of each further line.

The output of the step is the text of the answer. Since 1.3.1 that includes the text of
the files an app sends and the addresses of files it only names. A picture or another
file cannot be passed on; when an app sends nothing else, the output says so. An answer
that is JSON stays alone, so the next step can read it. Of an answer longer than 100,000
characters the output keeps the beginning and ends with `… [truncated]`. Lines of a
server that are no MCP messages, such as a greeting, are passed over.

**Settings → Apps → Check this app** checks one app when you click it: the
program is found, it starts and completes the MCP handshake, it lists its tools, and
the tools your saved workflows use on it are there (MCP steps' tools and the
`jira_get_issue` or `stories-get-by-id` lookup Ticket steps call, of which one is
enough). It never calls a tool. A failure says
where the check stopped and what to do next, quoting the server's error output; a
silent server is stopped after 45 seconds, and **Cancel check** stops it sooner. The
check proves the server answers and lists its tools, not that a tool works with your
data or credentials.

## Choose an app in a draft

In setup, choose **Apps → + Connect an app**. You can also use
**Settings → Apps → + Add an app**. Review the program and its
access before connecting. Follow the preset’s sign-in instructions and
check the tools the server offers.

During generation, Orchevia checks up to four enabled servers in parallel
and includes up to 100 tools per server in the draft context. It ranks up to 500
known tools by name and description first. Name the tool explicitly when you
know it. With little room, matching tools keep their required arguments before
other details. A missing suggestion does not mean the server lacks the tool.
Check the server and the arguments before using a draft. In **Proposed
steps**, choose a matching app for each new tool step. Ticket steps need
Jira or Shortcut lookup. Choose the account you intend to use, even if only
one appears. Refining an existing step preserves its connection.

Open **Apps still to check** to retry a skipped or unavailable server
without redrafting the workflow. If the server configuration changes,
check it again. You can also save the workflow and finish setup in the
editor before running.

## Choose an app in a template

In **Templates**, choose **Use template**. Under **Connected apps**, check
an enabled app to see which steps it can handle. For example, in **Summarize
a Web Page**, choose **Check Fetch web pages**, then select the account
offering `fetch` for **Fetch the page**. Checking launches the configured
server and lists tools. It does not fetch the page.

Choose each app explicitly, even with a single connection. Saved assignments
are listed separately. If an app changes before you save, review its updated
settings and check it again. You can also leave the choice blank and complete
setup in the workflow before running.

## Connection recipes

In **Settings → Apps → + Add an app**, search for the service by name. The five additions in 1.4.3 use Node.js. Check the setup on the computer before choosing tools in a workflow.

- [Atlassian Rovo](https://support.atlassian.com/bitbucket-cloud/docs/connect-your-ai-coding-tools-to-bitbucket-cloud/) signs in to Jira, Confluence and Bitbucket Cloud. Keep the Jira & Confluence setup for existing Ticket steps that use its tool names.
- [Mapbox](https://docs.mapbox.com/location-ai/mcp-servers/mcp-server/) can look up places and routes.
- [Google Developer Knowledge](https://developers.google.com/knowledge/mcp) searches developer guides. Enable the API, restrict a key to it and set `GOOGLE_DEVELOPER_KNOWLEDGE_KEY` on the computer before restarting Orchevia.
- [DigitalOcean](https://docs.digitalocean.com/reference/mcp/configure-mcp/) and the [Cloudflare API](https://github.com/cloudflare/mcp) can change resources. Check the account and access you grant before using either.

The four browser sign-ins depend on the provider and your account. Check the tools it returns before running a workflow.

Twelve more came in 1.5.0. Most of them are for everyday work and open a sign-in in your browser:

- [Dropbox](https://help.dropbox.com/integrations/connect-dropbox-mcp-server) lets only programs that it knows sign in directly. For Orchevia, make your own app in its App Console once. The setup lists the permissions.
- [Fastmail](https://www.fastmail.com/help/articles/15869557281295/), [Cal.com](https://cal.com/docs/mcp-server), [TickTick](https://help.ticktick.com/articles/7438129581631995904), [Readwise](https://readwise.io/mcp) and [Tally](https://developers.tally.so/api-reference/mcp) are for your mail, meetings, tasks, reading and forms.
- [Mailchimp](https://mailchimp.com/developer/mcp/guides/connect), [Bitly](https://dev.bitly.com/bitly-mcp/) and [Semrush](https://developer.semrush.com/api/v4/semrush-mcp/server-setup/) are for newsletters, short links and search results.
- [Qonto](https://docs.qonto.com/mcp/overview) and [Mollie](https://docs.mollie.com/docs/mollie-mcp-server) work with your money. Put an approval before a step that creates or changes something there.
- [Azure DevOps](https://github.com/microsoft/azure-devops-mcp) runs on your computer with Microsoft's own program.

The MCP server of [Stripe](https://docs.stripe.com/mcp) takes only an agent API key or a browser sign-in from 11 January 2027. Other keys stop working there, restricted ones too. This is not about the ready actions of the business app Stripe, which keep their own key.

Open **Settings → Apps → + Add an app** and pick a setup, or choose **Another app** for one that is not in the list. A setup fills in the command and arguments, lists how to sign in, writes
the `export` lines for your shell profile, checks which of those variables the
running app can see (names only, never values), and lists tools you can call.
Save the server, choose **Check this app**, then select the server and one of its
tools in an **App tool** step. Jira and Shortcut also work in a **Ticket** step.

![Business apps, mailboxes, and the apps that an AI step can use](./images/settings-apps.webp)

The list marks the setups you already saved with **Set up**. Choose one to open it, or
to set up a second copy. An app that also has [ready actions](./business-apps.md), such as
HubSpot, is there once and shows both ways. Each saved server says which setup it came from. A server saved from an earlier version of a setup, such as the v0.3.0
**Jira** setup (`uvx mcp-atlassian`, now **Jira & Confluence** with `--read-only`),
offers **Review the update**: the form opens with the current name and arguments,
and nothing changes until you save. Servers saved from the earlier Gmail and Google
Docs setups run a different server (`gws-mcp-server`) with fewer services, so they
are not offered Google Workspace as an update. **List tools** and **Check this app** can be
hidden again with the same button.

### More apps from the public registry

Type a name in the same list and press **Search the public registry**. It searches the
[official MCP registry](https://registry.modelcontextprotocol.io), where companies and
developers publish thousands of apps. Orchevia has not checked them, so it shows what helps
you decide:

- **Who published it.** The registry checks that a publisher owns the website or the GitHub
  account in this name. `stripe.com` is Stripe itself; another name with "Stripe" in the title
  is somebody else.
- **Where it runs.** An **online** app gets what your steps send to it. One that **runs on this
  computer** is a program with your own permissions. It is saved in the one version you saw.
  After you save it, a step, **Check this app** or a new workflow draft can start it.
- **Which keys it needs.** Choose saved keys for them. Values never go into the arguments.

Apps that need unusual rights on the computer, have no fixed version, want a secret in their
arguments, or have an address in your own network are left out. Add such an app by hand with **Another app**.

These servers are Orchevia's own, for App tool and Ticket steps. Agent steps also
reach the connectors and MCP servers set up in Claude Code or Codex; see
[Abilities from your own setup](agents.md#abilities-from-your-own-setup).

A server gets its keys from **Settings → Keys** (since 1.2.0), or from the environment the
app was started from. Remote services run through
[`mcp-remote`](https://github.com/punkpeye/mcp-remote), which signs in through your
browser and keeps its tokens in `~/.mcp-auth`; a header such as
`Authorization:Bearer ${STRIPE_AGENT_API_KEY}` holds only the variable name, and
`mcp-remote` expands it. To try such a command in a terminal, put the header in single quotes. Setups with a placeholder (a folder, a repository or a
project reference) cannot be saved until you replace it.

For public documentation, [Microsoft Learn](https://github.com/MicrosoftDocs/mcp)
and [OpenAI Docs](https://developers.openai.com/learn/docs-mcp) support read-only
searches without a key or sign-in. Pass a `query` to `microsoft_docs_search` or
`search_openai_docs`. The selected service receives your search text, so keep
credentials, private code and personal data out of the query.

| Category         | Setup                  | Command                                                                                                                  | Sign-in                                                                                                 |
| ---------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Work & docs      | Google Workspace       | `uvx workspace-mcp --tools gmail drive calendar docs sheets --read-only`                                                 | `GOOGLE_OAUTH_CLIENT_ID`/`SECRET`, `USER_GOOGLE_EMAIL`                                                  |
|                  | Microsoft 365          | `npx -y @softeria/ms-365-mcp-server --read-only`                                                                         | One-time `--login` in a terminal                                                                        |
|                  | Slack                  | `npx -y slack-mcp-server@latest --transport stdio --enabled-tools …`                                                     | `SLACK_MCP_XOXP_TOKEN` or `SLACK_MCP_XOXB_TOKEN`                                                        |
|                  | Notion                 | `npx -y mcp-remote https://mcp.notion.com/mcp`                                                                           | Browser                                                                                                 |
|                  | MarkItDown             | `uvx markitdown-mcp`                                                                                                     | None                                                                                                    |
|                  | Pandoc converter       | `uvx mcp-pandoc`                                                                                                         | None (needs `pandoc`; TeX Live for PDF)                                                                 |
|                  | Todoist                | `npx -y mcp-remote https://ai.todoist.net/mcp`                                                                           | Browser                                                                                                 |
|                  | monday.com             | `npx -y mcp-remote https://mcp.monday.com/mcp`                                                                           | Browser                                                                                                 |
|                  | Zapier                 | `npx -y mcp-remote https://mcp.zapier.com/api/v1/connect`                                                                | Browser                                                                                                 |
|                  | Airtable               | `npx -y mcp-remote https://mcp.airtable.com/mcp`                                                                         | Browser                                                                                                 |
|                  | Intercom               | `npx -y mcp-remote https://mcp.intercom.com/mcp`                                                                         | Browser                                                                                                 |
|                  | ClickUp                | `npx -y mcp-remote https://mcp.clickup.com/mcp`                                                                          | Browser                                                                                                 |
|                  | Trello                 | `npx -y mcp-remote https://mcp.trello.com/v1`                                                                            | Browser (grant only Read to keep it read-only)                                                          |
|                  | Calendly               | `npx -y mcp-remote https://mcp.calendly.com`                                                                             | Browser                                                                                                 |
|                  | Granola                | `npx -y mcp-remote https://mcp.granola.ai/mcp`                                                                           | Browser (transcripts on paid plans)                                                                     |
|                  | Fireflies.ai           | `npx -y mcp-remote https://api.fireflies.ai/mcp`                                                                         | Browser                                                                                                 |
|                  | Asana                  | `npx -y mcp-remote https://mcp.asana.com/v2/mcp 3334 --static-oauth-client-info …`                                       | `ASANA_CLIENT_ID` and `ASANA_CLIENT_SECRET` of your own MCP app, then browser sign-in                   |
|                  | Box                    | `npx -y mcp-remote https://mcp.box.com 3334 --static-oauth-client-info …`                                                | `BOX_MCP_CLIENT_ID` and `BOX_MCP_CLIENT_SECRET` from a Box admin, then browser sign-in                  |
|                  | DeepL                  | `npx -y deepl-mcp-server`                                                                                                | `DEEPL_API_KEY`                                                                                         |
|                  | n8n                    | `npx -y mcp-remote https://YOUR_N8N_HOST/mcp-server/http --header Authorization:Bearer ${N8N_MCP_TOKEN}`                 | `N8N_MCP_TOKEN`                                                                                         |
|                  | Excel workbooks        | `uvx excel-mcp-server stdio --allow-dir /path/to/workbooks --read-only`                                                  | None                                                                                                    |
|                  | Basecamp               | `npx -y mcp-remote https://mcp.basecamp.com/mcp`                                                                         | Browser                                                                                                 |
|                  | Evernote               | `npx -y mcp-remote https://mcp.evernote.com/mcp`                                                                         | Browser                                                                                                 |
|                  | Fathom                 | `npx -y mcp-remote https://api.fathom.ai/mcp`                                                                            | Browser                                                                                                 |
|                  | Wave                   | `npx -y mcp-remote https://mcp.wave.co`                                                                                  | Browser                                                                                                 |
|                  | Jotform                | `npx -y mcp-remote https://mcp.jotform.com/`                                                                             | Browser                                                                                                 |
|                  | Typeform               | `npx -y mcp-remote https://api.typeform.com/mcp`                                                                         | Browser                                                                                                 |
|                  | PandaDoc               | `npx -y mcp-remote https://mcp.pandadoc.com/v1/mcp`                                                                      | Browser                                                                                                 |
|                  | Egnyte                 | `npx -y mcp-remote https://mcp-server.egnyte.com/mcp`                                                                    | Browser                                                                                                 |
|                  | IFTTT                  | `npx -y mcp-remote https://ifttt.com/mcp`                                                                                | Browser                                                                                                 |
|                  | Make                   | `npx -y mcp-remote https://mcp.make.com/v2`                                                                              | Browser                                                                                                 |
|                  | Dropbox                | `npx -y mcp-remote https://mcp.dropbox.com/mcp 3334 --static-oauth-client-info …`                                        | `DROPBOX_APP_KEY` and `DROPBOX_APP_SECRET` of your own Dropbox app, then browser sign-in                |
|                  | Fastmail               | `npx -y mcp-remote https://api.fastmail.com/mcp`                                                                         | Browser (choose read, write or send)                                                                    |
|                  | Cal.com                | `npx -y mcp-remote https://mcp.cal.com/mcp?toolsets=…`                                                                   | Browser                                                                                                 |
|                  | TickTick               | `npx -y mcp-remote https://mcp.ticktick.com`                                                                             | Browser                                                                                                 |
|                  | Readwise               | `npx -y mcp-remote https://mcp2.readwise.io/mcp`                                                                         | Browser                                                                                                 |
|                  | Tally                  | `npx -y mcp-remote https://api.tally.so/mcp`                                                                             | Browser                                                                                                 |
| Business & sales | Attio                  | `npx -y mcp-remote https://mcp.attio.com/mcp`                                                                            | Browser                                                                                                 |
|                  | HubSpot                | `npx -y mcp-remote https://mcp.hubspot.com 3334 --static-oauth-client-info …`                                            | `HUBSPOT_MCP_CLIENT_ID` and `HUBSPOT_MCP_CLIENT_SECRET` of your own MCP connector, then browser sign-in |
|                  | Pipedrive              | `npx -y mcp-remote https://mcp.pipedrive.ai/mcp`                                                                         | Browser                                                                                                 |
|                  | Klaviyo                | `npx -y mcp-remote https://mcp.klaviyo.com/mcp?read-only=true`                                                           | Browser (Owner, Admin or Manager)                                                                       |
|                  | Google Analytics       | `pipx run analytics-mcp`                                                                                                 | `gcloud` login; `GOOGLE_APPLICATION_CREDENTIALS`, `GOOGLE_CLOUD_PROJECT`                                |
|                  | Square                 | `npx -y mcp-remote https://mcp.squareup.com/mcp`                                                                         | Browser (live data)                                                                                     |
|                  | Xero                   | `npx -y @xeroapi/xero-mcp-server@latest`                                                                                 | `XERO_CLIENT_ID`, `XERO_CLIENT_SECRET` (Custom Connection)                                              |
|                  | beehiiv                | `npx -y mcp-remote https://mcp.beehiiv.com/mcp`                                                                          | Browser                                                                                                 |
|                  | Buffer                 | `npx -y mcp-remote https://mcp.buffer.com/mcp`                                                                           | Browser                                                                                                 |
|                  | Ahrefs                 | `npx -y mcp-remote https://api.ahrefs.com/mcp/mcp`                                                                       | Browser                                                                                                 |
|                  | Close                  | `npx -y mcp-remote https://mcp.close.com/mcp`                                                                            | Browser                                                                                                 |
|                  | Lusha                  | `npx -y mcp-remote https://mcp.lusha.com/mcp`                                                                            | Browser                                                                                                 |
|                  | Instantly              | `npx -y mcp-remote https://mcp.instantly.ai`                                                                             | Browser                                                                                                 |
|                  | PayPal                 | `npx -y mcp-remote https://mcp.paypal.com/mcp`                                                                           | Browser                                                                                                 |
|                  | Mailchimp              | `npx -y mcp-remote https://mcp.mailchimp.com/mcp`                                                                        | Browser (reads only until you allow Write or Send)                                                      |
|                  | Bitly                  | `npx -y mcp-remote https://api-ssl.bitly.com/v4/mcp`                                                                     | Browser                                                                                                 |
|                  | Qonto                  | `npx -y mcp-remote https://mcp.qonto.com/mcp`                                                                            | Browser (owner, admin or accountant; others when allowed)                                               |
|                  | Mollie                 | `npx -y mcp-remote https://mcp.mollie.com/mcp`                                                                           | Browser                                                                                                 |
|                  | Semrush                | `npx -y mcp-remote https://mcp.semrush.com/v2/mcp`                                                                       | Browser (plan with API units)                                                                           |
| Travel & sports  | Kiwi.com flights       | `npx -y mcp-remote https://mcp.kiwi.com`                                                                                 | None                                                                                                    |
|                  | Airbnb search          | `npx -y @openbnb/mcp-server-airbnb`                                                                                      | None                                                                                                    |
|                  | Open-Meteo weather     | `npx -y -p open-meteo-mcp-server open-meteo-mcp-server`                                                                  | None                                                                                                    |
|                  | Strava                 | `npx -y mcp-remote https://mcp.strava.com/mcp`                                                                           | Browser (paid Strava plan)                                                                              |
|                  | trivago hotels         | `npx -y mcp-remote https://mcp.trivago.com/mcp`                                                                          | None                                                                                                    |
| Media & design   | Hugging Face           | `npx -y mcp-remote https://huggingface.co/mcp?login`                                                                     | Browser                                                                                                 |
|                  | Canva                  | `npx -y mcp-remote https://mcp.canva.com/mcp`                                                                            | Browser                                                                                                 |
|                  | Replicate              | `npx -y mcp-remote https://mcp.replicate.com/sse`                                                                        | Browser (paste your Replicate token there)                                                              |
|                  | Miro                   | `npx -y mcp-remote https://mcp.miro.com/`                                                                                | Browser                                                                                                 |
|                  | Mermaid Chart          | `npx -y mcp-remote https://mcp.mermaid.ai/mcp`                                                                           | Browser                                                                                                 |
|                  | YouTube transcripts    | `uvx --from git+https://github.com/jkawamoto/mcp-youtube-transcript@v0.8.5 mcp-youtube-transcript`                       | None (needs `git`)                                                                                      |
|                  | Wix                    | `npx -y mcp-remote https://mcp.wix.com/mcp`                                                                              | Browser                                                                                                 |
|                  | HeyGen video           | `npx -y mcp-remote https://mcp.heygen.com/mcp/hyperframes/`                                                              | Browser                                                                                                 |
|                  | Whimsical              | `npx -y mcp-remote https://mcp.whimsical.com/mcp`                                                                        | Browser                                                                                                 |
|                  | Lucid                  | `npx -y mcp-remote https://mcp.lucid.app/mcp`                                                                            | Browser                                                                                                 |
| Code & tickets   | Jira & Confluence      | `uvx mcp-atlassian --read-only`                                                                                          | `JIRA_URL`, `JIRA_USERNAME`, `JIRA_API_TOKEN`                                                           |
|                  | GitHub                 | `docker run -i --rm -e GITHUB_PERSONAL_ACCESS_TOKEN ghcr.io/github/github-mcp-server stdio --read-only …`                | `GITHUB_PERSONAL_ACCESS_TOKEN`                                                                          |
|                  | GitLab                 | `npx -y mcp-remote https://gitlab.com/api/v4/mcp`                                                                        | Browser                                                                                                 |
|                  | Linear                 | `npx -y mcp-remote https://mcp.linear.app/mcp/readonly`                                                                  | Browser                                                                                                 |
|                  | Shortcut               | `npx -y mcp-remote https://mcp.shortcut.com/mcp`                                                                         | Browser                                                                                                 |
|                  | Sentry                 | `npx -y @sentry/mcp-server@latest --skills=inspect`                                                                      | `SENTRY_AUTH_TOKEN`                                                                                     |
|                  | Chrome DevTools        | `npx -y chrome-devtools-mcp@latest --headless --isolated --no-usage-statistics --no-performance-crux`                    | None                                                                                                    |
|                  | Postman                | `npx -y @postman/postman-mcp-server`                                                                                     | `POSTMAN_API_KEY`                                                                                       |
|                  | SonarQube              | `docker run -i --rm --init -e SONARQUBE_TOKEN -e SONARQUBE_ORG --env=SONARQUBE_READ_ONLY=true sonarsource/sonarqube-mcp` | `SONARQUBE_TOKEN`; optional `SONARQUBE_ORG`                                                             |
|                  | Mintlify               | `npx -y mcp-remote https://mcp.mintlify.com`                                                                             | Browser                                                                                                 |
|                  | Azure DevOps           | `npx -y @azure-devops/mcp YOUR_ORGANIZATION`                                                                             | Microsoft sign-in at the first tool call                                                                |
| Web & research   | Fetch web pages        | `uvx mcp-server-fetch`                                                                                                   | None                                                                                                    |
|                  | AWS Knowledge          | `uvx fastmcp run https://knowledge-mcp.global.api.aws`                                                                   | None                                                                                                    |
|                  | Context7               | `npx -y @upstash/context7-mcp`                                                                                           | Optional `CONTEXT7_API_KEY`                                                                             |
|                  | Brave Search           | `npx -y @brave/brave-search-mcp-server --transport stdio`                                                                | `BRAVE_API_KEY`                                                                                         |
|                  | Microsoft Learn        | `npx -y mcp-remote https://learn.microsoft.com/api/mcp`                                                                  | None                                                                                                    |
|                  | OpenAI Docs            | `npx -y mcp-remote https://developers.openai.com/mcp`                                                                    | None                                                                                                    |
|                  | Cloudflare Docs        | `npx -y mcp-remote https://docs.mcp.cloudflare.com/mcp`                                                                  | None                                                                                                    |
|                  | Playwright browser     | `npx -y @playwright/mcp@latest --headless --isolated`                                                                    | None                                                                                                    |
|                  | Exa search             | `npx -y mcp-remote https://mcp.exa.ai/mcp`                                                                               | None (optional `EXA_API_KEY` header)                                                                    |
|                  | Firecrawl              | `npx -y firecrawl-mcp`                                                                                                   | `FIRECRAWL_API_KEY`                                                                                     |
|                  | Tavily                 | `npx -y tavily-mcp@latest`                                                                                               | `TAVILY_API_KEY`                                                                                        |
|                  | arXiv papers           | `uvx arxiv-mcp-server`                                                                                                   | None                                                                                                    |
|                  | Wikipedia              | `uvx wikipedia-mcp`                                                                                                      | None                                                                                                    |
|                  | Google Maps            | `npx -y mcp-remote https://mapstools.googleapis.com/mcp --header X-Goog-Api-Key: ${GOOGLE_MAPS_API_KEY}`                 | `GOOGLE_MAPS_API_KEY` (billing enabled)                                                                 |
|                  | Perplexity             | `npx -y @perplexity-ai/mcp-server`                                                                                       | `PERPLEXITY_API_KEY`                                                                                    |
|                  | DuckDuckGo search      | `uvx --with duckduckgo-mcp-server[browser] duckduckgo-mcp-server`                                                        | None                                                                                                    |
|                  | Apify                  | `npx -y mcp-remote https://mcp.apify.com`                                                                                | Browser (scraper runs are billed by Apify)                                                              |
|                  | Zotero                 | `zotero-mcp`                                                                                                             | `ZOTERO_LOCAL=true`, with Zotero running                                                                |
|                  | scite                  | `npx -y mcp-remote https://api.scite.ai/mcp`                                                                             | Browser                                                                                                 |
| Data & cloud     | Supabase               | `npx -y @supabase/mcp-server-supabase@latest --read-only --project-ref=…`                                                | `SUPABASE_ACCESS_TOKEN`                                                                                 |
|                  | PostgreSQL             | `uvx postgres-mcp --access-mode=restricted`                                                                              | `DATABASE_URI`                                                                                          |
|                  | Stripe                 | `npx -y mcp-remote https://mcp.stripe.com --header Authorization:Bearer ${STRIPE_AGENT_API_KEY}`                         | `STRIPE_AGENT_API_KEY`                                                                                  |
|                  | PostHog                | `npx -y mcp-remote https://mcp.posthog.com/mcp?readonly=true`                                                            | Browser                                                                                                 |
|                  | Neon                   | `npx -y mcp-remote https://mcp.neon.tech/mcp?readonly=true`                                                              | Browser                                                                                                 |
|                  | MongoDB                | `npx -y mongodb-mcp-server@latest --readOnly`                                                                            | `MDB_MCP_CONNECTION_STRING`                                                                             |
|                  | Grafana                | `uvx mcp-grafana --disable-write`                                                                                        | `GRAFANA_URL`, `GRAFANA_SERVICE_ACCOUNT_TOKEN`                                                          |
|                  | BigQuery               | `npx -y @toolbox-sdk/server --prebuilt bigquery --stdio`                                                                 | `gcloud auth application-default login` and `BIGQUERY_PROJECT`                                          |
|                  | Datadog                | `npx -y mcp-remote https://mcp.datadoghq.com/v1/mcp --header Authorization:Bearer ${DATADOG_ACCESS_TOKEN}`               | `DATADOG_ACCESS_TOKEN`                                                                                  |
|                  | Elasticsearch          | `npx -y mcp-remote https://YOUR_KIBANA_HOST/api/agent_builder/mcp --header Authorization:ApiKey ${ELASTIC_API_KEY}`      | `ELASTIC_API_KEY`                                                                                       |
|                  | Kubernetes             | `npx -y kubernetes-mcp-server@latest --config /path/to/kubernetes-mcp.toml`                                              | Your kubeconfig                                                                                         |
|                  | Terraform Registry     | `docker run -i --rm hashicorp/terraform-mcp-server --toolsets=registry`                                                  | None                                                                                                    |
|                  | Resend                 | `npx -y mcp-remote https://mcp.resend.com/mcp`                                                                           | Browser                                                                                                 |
|                  | Sanity                 | `npx -y mcp-remote https://mcp.sanity.io`                                                                                | Browser                                                                                                 |
|                  | Amplitude              | `npx -y mcp-remote https://mcp.amplitude.com/mcp`                                                                        | Browser                                                                                                 |
|                  | New Relic              | `npx -y mcp-remote https://mcp.newrelic.com/mcp`                                                                         | Browser                                                                                                 |
|                  | Honeycomb              | `npx -y mcp-remote https://mcp.honeycomb.io/mcp`                                                                         | Browser                                                                                                 |
|                  | Prisma                 | `npx -y mcp-remote https://mcp.prisma.io/mcp`                                                                            | Browser                                                                                                 |
| Local            | Filesystem             | `npx -y @modelcontextprotocol/server-filesystem --read-only /path/to/folder`                                             | None                                                                                                    |
|                  | Git                    | `uvx mcp-server-git --repository /path/to/repo`                                                                          | None                                                                                                    |
|                  | Memory graph           | `npx -y @modelcontextprotocol/server-memory`                                                                             | Optional `MEMORY_FILE_PATH`                                                                             |
|                  | Figma                  | `npx -y mcp-remote http://127.0.0.1:3845/mcp`                                                                            | Figma desktop app with Dev Mode                                                                         |
|                  | Obsidian               | `npx -y obsidian-mcp-server`                                                                                             | `OBSIDIAN_API_KEY` (Local REST API plugin)                                                              |
|                  | Time                   | `uvx mcp-server-time`                                                                                                    | None                                                                                                    |
|                  | Home Assistant         | `npx -y mcp-remote https://YOUR_HOME_ASSISTANT/api/mcp --header Authorization:Bearer ${HOME_ASSISTANT_TOKEN}`            | `HOME_ASSISTANT_TOKEN`                                                                                  |
| Apps & releases  | Firebase               | `npx -y firebase-tools@latest mcp`                                                                                       | `firebase login` once                                                                                   |
|                  | Netlify                | `npx -y @netlify/mcp`                                                                                                    | `netlify login`, or `NETLIFY_PERSONAL_ACCESS_TOKEN`                                                     |
|                  | Vercel                 | `npx -y mcp-remote https://mcp.vercel.com`                                                                               | Browser                                                                                                 |
|                  | Lovable                | `npx -y mcp-remote https://mcp.lovable.dev --header Lovable-API-Key:${LOVABLE_API_KEY}`                                  | `LOVABLE_API_KEY` (Business plan) or browser                                                            |
|                  | Mobile devices         | `npx -y @mobilenext/mobile-mcp@latest`                                                                                   | None (a booted simulator or emulator)                                                                   |
|                  | Maestro                | `maestro mcp`                                                                                                            | None; `MAESTRO_CLOUD_API_KEY` for cloud devices                                                         |
|                  | Webflow                | `npx -y mcp-remote https://mcp.webflow.com/mcp`                                                                          | Browser                                                                                                 |
|                  | Shopify developer docs | `npx -y @shopify/dev-mcp@latest`                                                                                         | None                                                                                                    |
|                  | WordPress.com          | `npx -y mcp-remote https://public-api.wordpress.com/wpcom/v2/mcp/v1`                                                     | Browser sign-in                                                                                         |

The commands, flags, variables and tool names were checked against each project's
README or registry entry in November 2026, and the setups added in 0.5.2, 0.5.3 and
0.6.0 in December 2026 (every remote one answered and offered browser sign-in). The 17
setups added in 1.1.0 were checked against each vendor's documentation in December 2026.
Asana, Box and HubSpot ask you to register your own app first; use the redirect URL
`http://localhost:3334/oauth/callback` there. Port 3334 has to be free while you sign in.
Kubernetes is read-only only when your configuration file has the line `read_only = true`.
Orchevia cannot check that, so the setup is not marked Read-only. Secrets that your account
can read are shown in both cases.

The [Nuxt UI server](https://ui.nuxt.com/docs/getting-started/ai/mcp) offers
component and documentation searches and a list of examples. Its preset uses
`npx -y mcp-remote https://ui.nuxt.com/mcp`. Searches go to Nuxt UI.

Orchevia also offers [DeepWiki](https://docs.devin.ai/work-with-devin/deepwiki-mcp)
for public repositories, [Astro Docs](https://docs.astro.build/en/guides/build-with-ai/)
and [Svelte](https://svelte.dev/docs/ai/remote-setup). Each uses the existing Node.js
bridge to a hosted server. They need no account. Queries leave your computer. Svelte
also offers code checks and playground links. Send only material you can share.
Use **Check server** to see which tools the service offers today.

Home Assistant expects an `https` address. For plain `http` at home, use port 8123 and add
the argument `--allow-http`. Your token then travels unencrypted on your network.
PostHog, Neon, MongoDB, Grafana, Klaviyo and Google Analytics open read-only, and
setup suggests the setups that need no account (Kiwi.com flights, Airbnb search,
Open-Meteo, YouTube transcripts, DuckDuckGo) for the work you tell it about. The earlier Google Docs and Gmail recipes became the single Google Workspace
setup; servers you already saved keep working. Notion's local server
(`@notionhq/notion-mcp-server` with `NOTION_TOKEN`) is no longer maintained, so the
Notion setup uses Notion's hosted server since 0.5.2; a server saved from the old
setup offers **Review the update**. MarkItDown turns a document of almost any kind
into Markdown for an App tool step: pass the file as a `file:///…` URI. If you use the `gws` CLI, `npx -y gws-mcp-server --read-only --services
docs,drive,gmail` still works with **Another app**.

Use the provider's own setup for agent-managed MCP, such as the [Slack MCP
server for coding agents](https://docs.slack.dev/ai/slack-mcp-server/connect-to-harnesses/)
or [Google Workspace remote MCP](https://developers.google.com/workspace/guides/configure-mcp-servers).
Settings → Apps registers the local servers used by workflow nodes.

### Apps, releases and app stores

Build, test and ship from workflows with the pieces above:

- **Build** locally with Command steps (`npx cap sync`, `npx cap build android`,
  `./gradlew bundleRelease`, `xcodebuild`), or on CI with a GitHub **runWorkflow**
  step that downloads the artifacts.
- **Test** with an Agent step that has the **Mobile devices** or **Maestro** server
  (in Claude Code or as an Orchevia MCP server) to install, open and drive the app
  on a simulator or emulator and take screenshots, or with Playwright or Claude in
  Chrome for web apps. A `waitChecks` step waits for the tests in CI.
- **Publish** with Command steps that run your release tools: `fastlane supply`
  (Google Play, with a service-account JSON key), `fastlane pilot upload` or
  `fastlane deliver` (TestFlight and the App Store, with an App Store Connect API
  key file), `eas submit`, `firebase deploy`, `netlify deploy`. They count as
  publishing steps; put a Approval before them. Keys stay in files or
  environment variables your tools read: Orchevia never stores them, and steps
  launched from the desktop see the variables of your desktop session (use
  `bash -lc '…'` to load a login shell's profile).

There is no official MCP server for App Store Connect or Google Play yet;
community servers exist (for example `@mgcrea/mcp-appstore-connect` and
`@w3wide/play-console-mcp`) and can be added with **Another app** at your own risk.

### MCP templates

Three templates call an MCP tool and hand its result to a planning agent as
data. They need no repository; the Use dialog names the setup each expects.

| Template             | MCP tool                                        | Setup           |
| -------------------- | ----------------------------------------------- | --------------- |
| Summarize a Web Page | `fetch` (`url`, `max_length`)                   | Fetch web pages |
| Answer from AWS Docs | `aws___search_documentation` (`search_phrase`)  | AWS Knowledge   |
| Slack Channel Digest | `conversations_history` (`channel_id`, `limit`) | Slack           |

## n8n import and export

**Workflows → More → Import / Export** exports the open workflow as n8n workflow JSON or
Orchevia Simple JSON, and imports either as a new workflow (laid out
automatically). Templates → **Import…** accepts n8n JSON too, and
**Share** on a card offers both formats. Paste exported n8n JSON onto an n8n canvas (Ctrl+V or
⌘V), or save it as a `.json` file and use _Import from File_.

![The n8n export preview lists conversion notes before copying the JSON](./images/n8n-export.webp)

| Orchevia step        | n8n node                                      | Notes                                                                        |
| -------------------- | --------------------------------------------- | ---------------------------------------------------------------------------- |
| Start and run inputs | `manualTrigger` and a “Workflow inputs” `set` | `{{input.x}}` becomes an expression on the inputs node.                      |
| Command, Git, GitHub | `executeCommand`                              | The same `git` and `gh` commands; a working folder becomes `cd <dir> &&`.    |
| AI agent             | `executeCommand`                              | Calls the profile's CLI (`claude -p`, `codex exec`, `gemini --prompt`, …).   |
| Condition            | `if`                                          | True and false outputs keep their branches.                                  |
| Failure edge         | error output                                  | The node uses “continue (using error output)”.                               |
| Approval             | `wait`                                        | Resumes on its webhook; swap in a “send and wait” node to approve from chat. |
| Ticket               | `jira` (issue → get)                          | Connect Jira credentials in n8n; Shortcut needs an HTTP Request node.        |
| Web page or service  | `httpRequest`                                 | The saved key is not exported.                                               |
| Wait                 | `wait`                                        | The same time.                                                               |
| List, message        | `noOp` placeholder                            | The note says what the step did.                                             |
| MCP tool             | `noOp` placeholder                            | n8n calls MCP only from an AI Agent; the note keeps the tool and arguments.  |

Values a step inserts (`{{input.x}}`, `{{node.x.output}}`) are exported inside
single quotes with their own quotes escaped, so in n8n a value stays one argument,
as it is in Orchevia; a step's own `sh -c` script keeps inserting values as shell
text, as it does in Orchevia.

A step that is [not finished](#steps-that-are-not-finished) becomes a `noOp` placeholder with the reason
in its note. n8n goes past it, so replace that node first.

### Bring a workflow from n8n

1. In n8n, open the workflow and choose **Download**. Or select its nodes and copy them.
2. In Orchevia, open **Workflows → More → Import / Export**, choose **Import** and open the file, or paste it.
   Before you create the workflow, you see how many nodes work the same and how many do not.
3. Choose **Create workflow**. The **report** opens. It has one line for each node, in the order of the
   workflow, and one for each setting of the whole workflow that matters.
4. Go through the lines and finish the steps that are not finished. Tick a line when you have dealt with it.

The report stays with the workflow, also after a restart: **More → Report of the import**. **Save as a
file** writes it as Markdown. An import under **Templates** shows only what is not the same, without the
report.

Each line says one of these:

| Result                       | Meaning                                                                                                      |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Works the same               | The step gives what the node gave in n8n. Orchevia says this only for cases that its own tests compare.      |
| Works a little differently   | The line says what is different, such as one message for a whole list in place of one for each item.         |
| You have to connect it again | The line names the key, account, AI or app. An n8n file does not have them, and Orchevia never guesses them. |
| Not supported                | The line says what you can do instead. A node that does work becomes a step that stops the run.              |

**Nothing starts by itself.** A schedule, a mail trigger, a feed or a folder that n8n watched becomes a
proposal in the report, and it is off. **Set it up…** opens the form with the time and the time zone of
n8n, and it starts only after you save it. A webhook is not supported, because Orchevia does not open your
computer to calls from the internet. Its values become questions at the start of a run. Switch the workflow
off in n8n before you switch it on here, or both do the work.

What the nodes become:

| n8n                                                                                             | Orchevia                                                                                                                          |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Triggers                                                                                        | **Start**, and a proposal in the report                                                                                           |
| HTTP Request, RSS Read                                                                          | **Web page or service**, without the key                                                                                          |
| Limit, Sort, Remove Duplicates, Split Out, Filter                                               | **Work on a list**. A Filter for one record becomes a Condition                                                                   |
| If                                                                                              | **Condition**                                                                                                                     |
| Edit Fields (Set)                                                                               | **Work on a list** when it only picks fields that a list step or the end needs. Otherwise no step. [More](#edit-fields-from-n8n)  |
| Slack, Discord, Telegram, Mattermost, Teams                                                     | **Send a message**. You choose who gets it                                                                                        |
| Wait, up to 12 hours                                                                            | **Wait**                                                                                                                          |
| Send and wait, Wait for a call, waits of more than 12 hours                                     | **Approval**. When it shows a text that a later step sends, you [approve the exact words](./execution.md#approve-the-exact-words) |
| AI Agent, LLM chain and the nodes of the AI services                                            | **AI step**. You choose the AI. Its memory and tools of n8n are not taken over                                                    |
| Execute Command                                                                                 | **Command**, which waits until you have read it and choose **Use this command**                                                   |
| Execute Workflow                                                                                | **Run a workflow**. Import that workflow too, and choose it                                                                       |
| Jira "get issue"                                                                                | **Ticket**                                                                                                                        |
| Merge, Aggregate, No Operation, sticky notes                                                    | No step                                                                                                                           |
| Switch, Loop Over Items, Code, Google Sheets, Gmail and all others, also nodes of the community | A step that stops the run and says what you can do                                                                                |
| Disabled nodes, and nodes that no trigger reaches                                               | Left out, as n8n does not run them                                                                                                |

Orchevia follows only simple n8n expressions, such as `{{ $json.title }}` and
`{{ $('Get rates').item.json.total }}`. It never runs JavaScript of a file. The report names every other
expression, and the step that needs it is not finished. `first()` and `last()` are taken over only where
it is certain that one item comes. The answer of a web address can have several, so there you finish the
step yourself. An AI gets no more fields of the items than its task names in n8n. When a node reads several fields that Orchevia
cannot know, each one becomes a question of its own, with the name of the field.

#### Edit Fields from n8n

It becomes the step **Work on a list** with **Keep only some fields** when both of these are true:

- It only picks fields of the step before it, also with a new name, and leaves out all others.
- Something needs these fields together. The run can end with them, or a Limit, Sort, Filter, Remove
  Duplicates, Split Out or Aggregate comes after it.

The steps after it then read its result, so a field that it left out does not come back. For example, a web
address answers with this:

```json
{
  "args": { "other": "drop-this" },
  "headers": { "User-Agent": "demo-client", "Host": "example.invalid" },
  "origin": "demo-origin",
  "url": "https://example.invalid/get"
}
```

Edit Fields is the last node. It picks `{{ $json.origin }}` as `origin` and
`{{ $json.headers["User-Agent"] }}` as `User-Agent`. The run ends with this:

```json
{ "origin": "demo-origin", "User-Agent": "demo-client" }
```

Each value stays as it is. When n8n also turns one into a number, a yes or no, a list or an object, the report
names the field.

With a fixed value, an expression that does more than read one field, or **Include Other Input Fields**, it is
not a step. The steps after it use its values, and a fixed value that they need becomes a question at the start
with that answer. When the run ends there, its result is that of the step before, and the report says so.

Files of more than 5 MB, files that are not complete and files with several nodes of the same name are
refused with the reason. Remove pinned data in n8n when a file is too large.

### Steps that are not finished

A step that needs you has a dashed frame and the words **Not finished yet**. Every kind of run stops there,
also a rehearsal and a start by itself, and says why. Nothing after it runs. The failure way of the step is
not used, so a run cannot look as if it worked.

Open the step, make your choices and press **It is ready**. For a command, read it and press **Use this
command**, or write another one. You can also add another step and delete this one.

### Compare with n8n

The report can show whether the workflow does the same as n8n did in a real run. Give it one of these:

- **Pinned data.** Pin the output of the nodes in n8n and download the workflow. The import keeps the pinned
  data when you leave the tick there. Later, choose **Add a saved run…** and open that file.
- **A saved execution.** n8n has no button for this, but its
  [API](https://docs.n8n.io/api/) gives one: `GET /api/v1/executions/123?includeData=true`, with the number
  of the execution. Save the answer as a file and open it with **Add a saved run…**. A list of up to 10
  executions works too.

**Compare with n8n** goes through the workflow with the values of that run. Where a node read something or
asked an AI, the test uses what n8n got. It sends nothing, changes nothing, and asks no service and no AI.
For each step and for the end result you see **Same**, **Different** with both values, or **Not tested**
with the reason. A step that only took over the answer of n8n counts as not tested, and so does a step that
is not finished. When n8n has no answer for such a step, the test ends there. When several steps lead to the
end, the end result is that of the last one, as in the report of every run. The whole is **Same** only
when every step and the end result are. A step of your own that sends something has nothing in n8n to
compare it with, so it counts as not tested.

A run that was not over, whose data n8n has hidden, or that does not fit this workflow is refused with the
reason. A node that ran several times, or that gave files, is left out of the comparison and named. Fields
that look like keys or passwords are emptied before anything is kept.

The run is kept as an [example](./execution.md#test-a-change-on-past-work) on this computer. You find it
under **Examples and tests**, and later changes are tested on it too. An export of the workflow does not
contain it.

## Example: ticket-to-draft-PR

```text
Manual input: ticket key ({{input.ticket}})
  ↓
Ticket node (Jira via MCP) → ticket.* variables
  ↓
Git status (clean check)
  ↓
Worktree add / branch create
  ↓
AI Plan → Approval → AI Implement
  ↓
Tests (command)
  ↓
AI Reviews
  ↓
Commit staged → Create draft PR
  ↓
End
```

Every write step (stage paths, commit message, PR title/base/head) is explicit
node configuration — no special-case engine code.

## Manual integration tests

`crates/core` tests use temp repos, fixture `gh`, and fixture MCP servers
(all offline). Optional live checks against your own tools are out of scope
for CI: use a scratch workflow in the desktop app instead.
