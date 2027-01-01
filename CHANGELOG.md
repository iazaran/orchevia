# Changelog

All notable changes are recorded here, following
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.5.0] - 2027-01-01

### Added

- **Build with AI** is the new name for drafting a whole workflow, and it has its own amber and pink button on Home, in Workflows and in Templates. Describe your work in your own words. Your AI builds the steps, and you check them before anything runs. It is there in Simple and in Advanced.
- **Two-way messages** with Slack, WhatsApp, Telegram, Discord and Microsoft Teams. Connect a service in **Settings → Apps → Messages**, and a message of a customer starts a workflow. The answer goes back into the same chat or thread, with a file if you like.
  - The new page **Conversations** has every conversation with its history. Answer there yourself, hand a conversation over to you and give it back to the workflow. It is in the menu once you use messages, and on a phone in the bar at the bottom. Whoever waits for you is also on Home under **Needs you**, until you answered.
  - Three ready workflows: **Answer Customer Messages**, **Requests from Messages into a Table** and **Reply When We Are Closed**. The first one shows you each answer before it goes out, until you let it answer by itself. Everything that your facts do not say, complaints and refunds come to you.
  - **Build with AI** understands "when a customer writes on WhatsApp, answer from our price list".
  - Slack, Telegram, Discord and WhatsApp with Twilio need no public address. WhatsApp straight from Meta and Teams send messages to an address on the internet. Orchevia sets up a small receiver for them in your own free Cloudflare account.
  - Messages that came while the computer was off are fetched when it is back. Each message starts one run, also after a crash. Messages of bots start nothing, and after 12 automatic answers within an hour a person takes over.
  - **Run again** on such a run works with an example conversation, so a customer never gets the same answer twice.
  - This was tested with local stand-ins for the services, not with real accounts. Look at the first messages yourself.
- `{{run.time}}` and `{{run.weekday}}` are the time and the day on which a run started, and a condition can compare with an answer from the start form, such as `{{input.closes}}`: tick **Take the value of …** below the field. So a workflow can act outside your opening hours. Conditions that compare with written words mean the same as before.
- No idea what to write? **Help me describe it** shows ideas for your kind of work and sentences to add, such as "Ask me before you send anything".
- **When does it start?** follows your words: "every Monday at 9" or "when an invoice arrives in a folder" is recognized, in all five languages. After the draft, **Set up the start** opens the automation already filled in. Nothing starts by itself before you save it there.
- When the company behind a model stops it, Home and the AI itself say so, with the day and the source. Examples are Claude Opus 4.5 on 22 January 2027, and GPT-4o and GPT-4.1 in the OpenAI API on 14 January 2027. Where the company names one replacement, one click switches the AI to it. A step that fails because its model is gone says that too.
- Twelve more app setups for AI steps: Dropbox, Fastmail, Cal.com, TickTick, Readwise, Tally, Mailchimp, Bitly, Qonto, Mollie, Semrush and Azure DevOps. That makes 144. They follow the documentation of each company and were not tried with a real account.
- Is the answer to a task from Home almost right? Write below it what should be different, such as "shorter" or "in French", and choose **Do it again with this change**. The same AI gets your task, its files, this answer and your words, and gives a whole new answer in a run of its own. The first answer stays, and you can change the new one again. Only one change at a time works in the folder of a task. This was tested with stand-ins for the AI.
- When something works differently for people who already use Orchevia, a bar at the top says so until you close it.
- A finished run has **Run again**, with the answers from last time filled in, and **Change how it works**, which opens its workflow.
- **Connect an AI** now opens one small window over the page where you are, and closes again when it is done. Nothing you wrote or chose is lost. Every place that used to say "Set up an AI", "Add an AI" or "Find an AI" uses these words now.
- On the page of an assistant, **Connect mailbox**, **Choose the folder** and **Choose** show at once what a job still needs. Before, the mailbox was hidden under More.
- Home names the assistants that already do what you write, beside your own workflows and templates.
- The search in Templates also knows everyday words, in all five languages: "scan", "papers" or "invoices folder" finds **A Table from New Documents**.

### Changed

- Runs shows the whole answer to a task from Home, also a long one. Such a task no longer ends with a short summary of its own. For saved workflows and earlier runs, the Report shows the whole reply when the text above its Result heading has up to 1,500 characters. With more text it shows the short result, and **Open full report** has the rest.
- **What is certain** in Runs is now called **Checks in this run**. When no check ran it is one closed line, and the button to share the checks is inside it.
- **Draft a workflow** on Home and **Generate** in Workflows are now the same button, **Build with AI**.
- While you describe your work, Orchevia suggests only templates and workflows that do the same work. Words such as "ask" or "page" alone bring up nothing any more.
- Cursor's command-line tool is now Grok Build. The text beside it says so. A saved AI that uses it keeps working.
- The Stripe setup for AI steps says which keys it takes. From 11 January 2027 the MCP server of Stripe refuses every key that is not an agent API key. If you connected it with another key, make an agent key or sign in through the browser before that day. Ready actions with Stripe keep their own key.
- **Automations** is one list now, with one button, **+ New automation**. What used to be called a watcher is an automation too. An automation that waits for messages no longer shows when it "checks next", because it starts when a message comes.
- **AI agents** in Settings is now **Your AIs**, like everywhere else in the app.
- **Look for changes** is now **Compare with the files now**. It is not there when nothing can be compared. **Prepare a copy to share** is now **Share these checks…**.
- A run that waits for you shows its question first, and the buttons for your answer stay in view while you read. What is known about the run stands below.
- On a finished run, **Keep as an example** and **Add to memory** are in the menu with the three dots. On a phone, the buttons above Runs and the Inbox are in such a menu too, so that the list begins higher.
- Runs without any run says where to begin.
- Before a run starts, Orchevia says how many answers are missing, and takes you to them, instead of **Ready**. In Simple, **Dry run** is under **More ways to run**.
- The search (Ctrl/⌘ + K) understands everyday words. "Dark", "mailbox" or "stop automation" lead to the right place, also inside Settings.
- Messages no longer pile up in the corner. The newest one is there, a problem that it covers comes back after it, and what you have read goes away when you open another page or window. The note after a switch between Simple and Advanced is shorter and closes by itself.
- On a phone, small signs such as the help mark, the plus between two steps and a row of a recent run answer to a finger beside them too.
- **Usage & costs** begins with this month, the same days as on Home, and shows one amount. Without your plans, that is the API value under its own name. The other numbers are under **How this is counted**, which is open in Advanced.
- In a wide window, the pages of Settings stand in a list at the side. General begins with the language and how Orchevia looks. The version, the updates and **Run setup again** are further down.
- The number beside the Inbox also counts each run that waits for you. **Sent and changed** moved from the Inbox to Runs, because it is what your runs did. The Inbox is for what still needs you.
- **Help** on each page points at more of its parts, also in Settings, on the map of a workflow and inside the menus of a phone. Its texts use the present names.
- Quiet buttons have a visible border in the light theme, and numbers and symbols that were too pale there are easier to read.
- **Let it repeat** is gone below a task that you gave to an assistant. It made a workflow that could never start. Let the jobs of an assistant repeat from its own page.
- Home is shorter. Each thing stands there once: **Your shortcuts** is now part of **Your workflows**, and what is empty is left out while you begin. What waits for your answer stands above everything else, and "1 waiting for you" opens it.
- The welcome screen asks one thing: what your work is. Simple or Advanced is a choice in the sidebar, as before.
- **Try an example** in **Get set up** opens the example with made-up invoices at once. The amounts are written as in your language.
- **Do it now** and **Try it with made-up examples** stay on the page of the assistant. Closing them brings you back to it.
- The menu of a workflow has one entry for examples, **Examples and tests**. **Share with examples** is inside it. In Simple, **Samples…** is under **Show all**.
- In a draft, the steps come before how long the AI took. A step that sends something without an AI is now described as "uses no AI. It sends or fetches something outside this computer".

### Fixed

- Closing **Build with AI** brings you back to the page where you opened it. On Home, your text is in the box again.
- The setup of a template no longer has a dimmed button without a reason. It says what is missing and goes there.
- The search box in Templates stays in its place while you type.
- The fact check understands a price list. "A puncture costs 12 EUR" has a source when the same text also says what a repair costs, and a price that belongs to something else is now pointed out. "Open on Saturday" has a source when your opening hours say so.
- A quoted message in a report looks like a quote, without a `>` sign before every line. A quote of one paragraph in a reply without other formatting keeps its signs, because logs have such lines too.
- Bold names of files and commands in a report no longer show their stars.
- A plain web address in a formatted report can be clicked. An address with a user name or a password stays text, also when the password is hidden.
- When a prompt gives a file another name, such as "rename a.md to b.md", the old name is no longer listed as a missing file.
- An **Edit Fields** node of n8n that keeps only some fields becomes a step of its own when the workflow ends with it. Before, the fields that it removed came back. A list step after it, such as Limit, now works on the fields that it kept. When Orchevia cannot do what the last node does, the report of the import says so.

## [1.4.3] - 2026-12-30

### Added

- Connect Vercel AI Gateway, DeepInfra, Scaleway, SambaNova and SiliconFlow with your own key. Set up Atlassian Rovo, Mapbox, Google Developer Knowledge, DigitalOcean and Cloudflare API for AI steps.
- Read repositories, reviews, tasks, records, contacts and projects with 14 actions across GitHub, GitLab, ClickUp, Airtable, Brevo and Clockify. Tests use local stand-ins. Check your connection before relying on the result.
- Draft a shift handover from notes. Try two handovers and two failing builds with made-up examples before using your own data.

### Fixed

- A missing value in a list of schedule times could start extra runs. Orchevia pauses invalid schedules and explains why in the Inbox. Imported n8n schedules flag changes in timing.
- Workflow drafts recognize more app names and keep a saved second reviewer. Usage can read additional provider cost formats.
- A later Claude Code answer after background work can complete the step. Refused tools and damaged output still fail it.
- Large Git status reports no longer crash the app. Adding records to a CSV that contains only a separator or blank rows now writes the column headings.
- After a dialog closes, the computer picks up changes from paired devices. Saving an MCP setup or switching an automation on or off checks for newer edits first.

## [1.4.2] - 2026-12-29

### Changed

- Desktop saves still update shared outlines. Online draft edits wait for review on desktop. Accept changes, reject them to restore the desktop outline online, or save a separate copy. You can also delete a draft that has no linked workflow here.
- Simple shows the date and time, activity, costs, shortcuts and recent runs on Home. Choose one result or a reusable workflow. Both views keep the same Settings tabs, Run ID, budget estimate, Dry run and Generate button. Technical step options still fold away.
- Workflow drafts match the names and words in descriptions of MCP tools before applying the limit of 100 per server. A large tool list could hide the requested action or drop its required arguments. Drafts now favor direct commands and app actions for routine work and ask for an explicit end to every route.

### Added

- Read project sections and tasks in one section of Todoist or Asana. The four new actions use the same connections. They were tested with local stand-ins.
- Set up LM Studio CLI for text tasks and Nuxt UI for documentation searches. Check the connection before using either in a workflow.

### Fixed

- After Arrange, reopening a workflow no longer brings back an earlier pan or zoom. Repeating the same arrangement avoids an unnecessary save.
- Making a sample from a real example could change the expected file location when part of the home folder name looked like a value to replace. The sample now keeps the same destination relative to home.

## [1.4.0] - 2026-12-29

### Added

- Choose Simple or Advanced on the welcome screen or in setup. Try a made-up invoice
  example without AI. In Simple, Home starts with a few editable everyday tasks.
  Switch at the top of the sidebar or under More on a phone. Each browser remembers
  its own view and choosing a kind of work keeps it.
- Workflow reliability on Home for 7 or 30 days, with failure streaks, links to failed runs,
  median times and a CSV of totals without names.
- Five actions to read projects and tasks from Todoist and Asana and list Asana workspaces.
  They were checked against stand-ins. Try a small project first.
- AIChat and ShellGPT profiles and MCP setups for DeepWiki, Astro Docs and Svelte.

### Fixed

- Home keeps practice and future runs out of the figures. An unreadable run no longer
  breaks the window. If the history is unavailable, Home offers another try.
- Run filters follow status changes and can be cleared even when results remain.
- When runs start together, they take turns fetching into the same Git project.
  This prevents a failed write on Windows when both need the same new commit.
- Step copies get distinct names in the app language on the plan and the map.

## [1.3.1] - 2026-12-28

A careful look at everything that the last big releases brought. There is nothing new to learn: what
you type stays, long workflows and long histories are faster, and many errors are gone.

### Changed

- **Large workflows open and react faster**, on the plan and on the map. Typing in a very long workflow
  JSON is faster too. It has no colours there.
- **A long run history no longer slows the window down.** Costs on Home and **Usage** load with less
  work, and Orchevia rests while its window is hidden.
- **Less memory while Orchevia waits**, and a smaller database file at the next start after you deleted
  many runs.
- **You can undo the file changes of a run for the whole 14 days**, also when many other runs came
  after it, as long as the copies fit into 1 GB. Before, only the last 20 runs were kept.
- **Questions before something is lost.** A form with changes asks before it closes, and so do the
  window of an assistant and a finished draft of the AI. **Cancel run** asks when the run waits for you
  or has worked for more than two minutes.
- **A step that reads a table stops when the table cannot be read right** and names the line, for example
  when a row has too many cells or a quotation mark stays open. Before, values could end up under the
  wrong name. A saved workflow that reads such a table can stop now.
- **A cron such as `5/15 * * * *` runs every 15 minutes** from minute 5 on, as in other programs and as
  the preview says. Before, it ran once an hour.
- **A schedule for a single date** that cannot start tries for 15 minutes. Then it is turned off, and its
  card says why.
- **A commit may take 10 minutes**, so the checks of your project can finish. Stop ends them.

### Fixed

**Building a workflow**

- What you typed for the AI is still there after a visit to Settings, and the draft from before stays
  when a new try fails.
- "Improve" and "Repair" with AI no longer empty a File step that the AI did not mention. The marks
  "This step only reads" and "stays on this computer" stay on steps that the AI did not change.
- Changing one value of an app step no longer cuts other values that have more than one line.
- Steps that you move on the map with the arrow keys stay where you put them, and Start can no longer be
  duplicated.
- Sections with more options stay open while you empty a field in them. The JSON editor waits for the
  text before you can type.
- "Teach by example" keeps what you decided when you go back to the examples.
- A workflow that signs in with a saved key can be saved and shared as a template. One with a password
  or a key in it is still refused, also when the password has several words, and the message names the
  step.
- Pressing "Save template" or "Import into my library" twice makes only one.
- When an AI cannot draft your workflow, you read why, for example that nobody is signed in.
- Setup asks before it goes on without an app that you were filling in, and keeps your answers when it
  could not read the saved ones.

**Runs**

- What you typed as an answer, a decision or feedback stays when you open another run or page. Feedback
  that was not sent before the run ended is still there to copy, and so is a task for an assistant that
  did not start.
- A run that ended while the disk was full no longer shows as running until the next start. When a run
  fails, none of its steps shows as running any more.
- When the result of a step cannot be saved, for example because the disk is full, Orchevia tries again
  without doing the work twice. If that does not help, the run stops and says why. Before, it could go on
  and end as a success without the result.
- Very long outputs without line breaks no longer stop the window, and what a long step is doing keeps
  moving until its end.
- One run that this version cannot read no longer hides all the others. While it works or waits, it stays
  in the list, and you can cancel it.
- Links in the answers of an AI work when the address has brackets or a title.
- Amounts and counts in reports follow your language, such as 1.250,50 in German.
- Usage, "What it brought" and "Sent and changed" never show the numbers of an earlier choice. Usage
  also counts what a run cost that another version of Orchevia wrote.

**AIs and what they cost**

- A conversation that goes on over several steps is no longer counted again in each step. Costs, the
  spend limit and the monthly budget count only what each step added.
- When the program of an AI stays open after its answer, the step takes the answer after a minute
  instead of failing at its time limit.
- A step no longer fails because Claude Code looked at a very large picture.
- An app step passes on the text of files that the app sends with its text, and the addresses of files
  that it names. An answer in JSON stays as it is. A very long answer says that it was cut.
- Apps that print a greeting or other lines work too.
- AI services can change several lines in a Windows file, and its line ends stay.
- A Codex agent with full access through its own options is shown as one, and `Bash(*)` counts as
  allowed.

**Schedules, Git and GitHub**

- Schedules and watchers go on after the clock of the computer was wrong.
- "A pull request gets feedback" also starts for comments on lines of code, and "Address Review Feedback"
  gives them to the AI, all of them also in a large review. A new commit alone no longer starts it, and
  very much feedback no longer stops it or starts it twice.
- Waiting for GitHub goes on for 10 minutes when the network is away, not only for half a minute. When
  GitHub says that something went wrong, Orchevia looks whether your comment or pull request is there
  before it says that it failed.
- A Git step that switches to a branch that does not exist never touches a folder with the same name.
  Before, changes in it that were not committed could be lost.
- The step that removes a worktree keeps it when a file or a commit in it is nowhere else, and says
  which one. This also counts for files in folders such as `build`, when they do not look like the work
  of a build.
- The changed files of a pull request are all listed, not only the first 100, and the step says when
  some are missing. They belong to the commit that the step names, also when somebody pushes meanwhile.

**Files, tables and mail**

- Rows that are added to an older CSV file from Excel keep its letters, such as ö and é, and find their
  columns. Tables that start with the line `sep=;` are read, and rows are added to them. True and false from a German, French or
  Spanish Excel are read as yes and no.
- Photos that a phone puts between the words of a mail are saved with its other files.
- "Reminders for Unpaid Invoices" writes no reminder for a credit note and says how many were left out.
- "Keep what matches" compares amounts with their currency, such as 1250.50 EUR. Comparing with "7 days"
  works like 7, and a value that is no number is an error, not an empty list.
- "Check the facts" compares the number in "3 free rooms" and sees the minus of an amount.
- "Is My Website Up?" tries three times before it says that your website does not answer.
- The welcome letter for bookings also starts for Dutch and more German mails, and invoices from mail
  for more words for receipts.
- Reading a website says when the button to the next page was not on the first page. Two website steps
  in a row no longer fail now and then.
- Linux shows notifications whose text starts with a dash.

**Connected devices**

- A browser that may only run and approve can no longer bring its own words into a command, through the
  note or the changed words of an approval, or through the tool of an app.
- On a slow connection, large workflows and results arrive. Before, they were given up after 10 to 15
  seconds.
- Changing an example, an automation or a memory in the browser no longer fails because the computer
  worked with it in the meantime.
- A form that was open for a while asks before it replaces a newer version of an AI, schedule or watcher,
  or brings back one that was deleted meanwhile.
- "Is it still there?" for a reply draft also works in a browser that may run and approve.
- On a phone, the number at the Inbox is easy to read in the dark theme.

**The app itself**

- An update that gets no more data stops after a minute and says so. Before, it could wait forever.
- The sample workflow no longer comes back after you delete all workflows.
- The search window keeps the chosen result in view.
- More messages are translated, for example why a website could not be read.
- The two buttons about Home in "New in Orchevia 1.3" open the example and the field.

## [1.3.0] - 2026-12-28

Find the right action with your own words, get better drafts, and see what a workflow does before you
set anything up.

### Added

- **Try an example** on Home: see the reminders for made-up invoices, without an AI, an account or an
  app. Nothing of it is kept.
- **Reminders for unpaid invoices from your business app**
  ([guide](./docs/business-apps.md#reminders-for-the-invoices-in-your-app)). They can come from Odoo,
  Pennylane, Billit, Lexware Office, sevdesk, Moneybird, Sage Accounting or Holded. A table file works
  as before. Nothing is sent: you read the reminders first.
- **Find an action in your own words** ([guide](./docs/business-apps.md#find-an-action)). Write "Which
  customers are overdue?" on Home and Orchevia shows the actions that fit, in five languages and
  without asking an AI. **Apps** on Home and Ctrl+K show every business app. Choosing an action opens a
  new workflow with it, and nothing runs yet.
- **Four steps around a review on GitHub** ([guide](./docs/pr-review.md#reviews-by-people-and-bots-on-github)):
  push the branch, ask people for a review, wait for it, and answer its conversations. A push is never
  by force, and an answer is never written twice. An AI that drafts a workflow knows these steps.
- **Choose the tools of an app** ([guide](./docs/agents.md)). An AI service or a model on your own
  computer can get single tools of an app instead of all. That also makes apps usable that have more
  tools than a model can take.
- **Rules for every AI step** ([guide](./docs/agents.md#the-rules-of-a-workflow-v130)). Write the
  background, the style and what never to do once for the whole workflow. A step can do without them.
- **Start a copy of your project from the newest state on the server**
  ([guide](./docs/integrations.md#start-from-the-newest-state-on-the-server-v130)). When Orchevia
  cannot get it, the run stops before its first step and says why.
- **What runs left behind**, under **Settings → Tools & folders**: the copies of projects that are still
  on your computer, with their size and age, and why one has to stay. Remove the ones that Git has all
  the work of.
- **Add an alert service where you choose who gets a message**, without leaving your workflow.
- **Missing environment variables**: when a script uses an environment variable that
  Orchevia does not see, Preflight names it and says how to set it on your system. It also says when a
  tool of an app wants other fields than the step fills in.

### Changed

- **Better drafts.** Name your apps and the draft uses their ready actions. Name none, and it gets the
  ones that fit your words. It puts what changes on the start form, corrects only what a review found,
  and ends every way in a report. For work on code, each run can have its own copy of the project.
- **The page of a draft** says how many steps ask an AI each time, and which other steps send or fetch
  something. You choose the connections there, once for each app.
- **A review of a draft names what matters.** It lists only the programs and files that a workflow
  really needs, and warns about steps at the same time only when both can run. Steps that stop the run
  when they fail are one line, which also says how to let another AI take over.
- **Add a step** shows a ready action before an AI step, when one fits your words.
- **The list of apps** says which ones are set up and which work without AI. When a product has no
  ready action, it says so and shows the other ways.
- **Honest about what was tried.** An action that was made from the documentation of a service and not
  yet tested with a real account says so.
- **The window for websites** ([guide](./docs/integrations.md)) asks its questions in its own bar, so
  they no longer open behind it. It tells a check for robots from a page to sign in, and says when a
  website does not work there.
- **Assistants** says why none of them fits your work, and offers ready-made workflows or a draft.
- **Opened parts** have a soft background of their own, so you see what belongs together and can be
  closed again.
- **What is certain** in a run explains itself.
- When an app has more entries than a step reads, later steps and messages can say so.

### Fixed

- **Codex 0.180** wants two options written in another way. Orchevia asks the installed Codex what it
  knows, so older versions still work.
- Every **Copy** button shows a check mark, or says that nothing was copied. One of them looked like an
  alert.
- The exact command of a step and hidden words can be hidden again after you showed them.
- Unpaid invoices from Pennylane and sevdesk name the customer, and those from sevdesk have a due day.
- A copy of a project that somebody locked in Git is kept, and Orchevia says so.
- An optional question of a drafted workflow no longer stops a run that starts by itself.
- Undo leaves a file as it is when a damaged record of another run was written at almost the same time.

## [1.2.1] - 2026-12-25

A small release that makes 1.2.0 easier to understand. All of it comes from people who used it.

### Changed

- **Help names its page.** The button in the sidebar says which page it is about, and a question mark
  stands beside the title of every page.
- **Assistants show your work first.** The others open with one press. When none fits your work, the
  page says so and lets you describe it instead.
- **Let other AIs use your workflows** says in plain words what it is for, with an example, and shows
  the two parts in order.
- **Keys** says who needs one: a service that asks for it, not Claude Code or Codex. In a browser, Keys
  and Websites say that you add them in Orchevia on your computer. The list also names the AIs that use
  a key, so nobody deletes one that is needed.
- **Simple and Advanced** tell you once what changed, with a
  [list of all differences](./docs/getting-started.md#simple-and-advanced).
- **Auto** as the theme says whether it is dark or light now.
- On Home, **What do I ask my AI again and again?** replaces a button that was hard to understand. It is
  there when a program is installed that keeps your questions.

### Fixed

- In the browser, a page that is newer than the app on the computer said "Could not verify the paired
  message." It now says that the computer has an older version, and what to do.
- The sidebar wrote the state of the connection and the account as one word.
- On a phone, the last line under **More** did nothing when you pressed it. It opens **Account & sync**
  again.
- The page that shows a draft named the result of a step `{{node.write.output}}`. It now says
  "Result of “Write one page”", as the workflow itself does.

## [1.2.0] - 2026-12-24

It takes repeated work off your hands, for any kind of work, and stays on your computer.

**The short version**

- Say what you want done, or start with a ready-made assistant. No drawing, no code.
- Many steps need no AI at all: read a page, a mail or a file, fill a table, send a message.
- Read the exact words before they go out. Nothing is sent twice.
- See what a workflow would do before it does it, and undo what it did to your files.
- Works in English, French, Dutch, German and Spanish, also on a phone.

### Added

**Easy to read, for everyone**

- **Steps** shows a workflow as a plan from top to bottom, with what happens if yes, if no and if
  something fails. Change it right there, also on a phone. The picture with boxes and lines is now
  called **Map**.
- **Simple** and **Advanced**: begin with what most people need, or see every setting. One click shows
  the rest, and workflows do the same in both.
- **A first task from your own work.** Say what you do and try a real task with a made-up text.
- **A Home of your own**: what waits for you comes first, then shortcuts to what you use often.
- **Help** on every page says what it is for and shows you where things are.
- **Five languages** ([guide](./docs/languages.md)) for the pages, messages, alerts, ready-made
  workflows and their results. Orchevia follows the language of your computer, and you can choose
  another one in Settings. The translations were not yet checked by native speakers.
- **Each result in the right language** ([guide](./docs/languages.md#language-of-the-results)). A reply is
  in the language of the mail that it answers, and what is for you is in yours. Tables can have their
  column names in any of the five.
- **On a phone** the pages are at the bottom, with their names, and a workflow opens as steps.
- **Browse** is there wherever a file or a folder is asked for, so no path has to be typed.

**Find out what to automate**

- **What could Orchevia do for you?** ([guide](./docs/advisor.md)). With your yes it looks at your runs, a
  folder, a mailbox or a description of your work, names what comes back and what preparing it could
  save, and says what is better left as it is. It looks on your computer only.
- **Do it now** ([guide](./docs/getting-started.md#do-a-task-once-then-let-it-repeat)). Type a task on Home
  and your AI does it once. When it was good, **Let it repeat** keeps it.
- **Find the work you repeat** ([guide](./docs/getting-started.md#find-the-work-you-repeat)) in what you
  asked Claude Code, Codex, Gemini CLI, ChatGPT or Claude. One press makes a workflow of it.
- **Teach by example** ([guide](./docs/teach-by-example.md)). Show two texts with your answers and one that
  gets none. Orchevia finds the rule without an AI and makes normal steps.
- **Seven assistants for a small business** ([guide](./docs/assistants.md)): front desk, bookkeeping, office,
  sales, customer care, deliveries and stock, and recruitment. They prepare the work, and you send,
  pay and decide.
- **30 new templates** (69 in all) for everyday and business work, some without any AI. The code review,
  the invoices and the mail replies bring made-up examples, so you can test them at once.
- **Three short demos** show a stale comment, an invoice that comes twice and a promise that nobody
  made, and how each one is stopped.

**Steps that need no AI and no program** ([guide](./docs/steps-without-ai.md))

- **Web page or service** reads a page, a news site, a blog, a podcast or a channel, and works with
  thousands of online services through simple forms. **Try it now** shows the result first.
- **From a website where I sign in** ([guide](./docs/steps-without-ai.md#a-list-on-a-website-where-you-sign-in)).
  Show Orchevia the way to your list once, and a step reads it again. It only reads, and stops when
  the website changed instead of giving you wrong data.
- **Work on a list** filters, sorts, counts, compares two tables and works out days and sums.
- **Pick values out of a text** takes names, dates and numbers out of texts that look the same.
- **Read or save a file**, **several files at once**, **Wait** and **Send a message** to your Inbox, phone,
  Slack, Discord, Teams or email.
- **Keep records in a table, each one once.** A forwarded invoice adds no second row, and a revised one
  never replaces the first by itself. What is unclear waits for you in one place.
- **Check the facts** ([guide](./docs/steps-without-ai.md#check-the-facts-in-a-text)) compares prices, dates
  and promises in a text with your bookings, files and mails, and shows the source of each.
- **Business apps** ([guide](./docs/business-apps.md)): 75 ready actions in 17 apps, such as Odoo, Pennylane,
  Billit, Sage, Excel, Outlook Calendar, Stripe and HubSpot. No action moves money.
- **E-invoices** ([guide](./docs/e-invoices.md)). Read, check, make and send them (UBL, CII, Factur-X,
  ZUGFeRD, Peppol) without an AI. Sending needs your own account at Peppyrus, Recommand or Billit.

**Workflows that start by themselves** ([guide](./docs/scheduling.md#watchers))

- They start with a new entry on a site, new text on a page, a new mail with its files, or when
  another workflow is done or failed. A few words keep a watcher quiet until something matters.
- Mail works with Gmail, iCloud, Yahoo, GMX and most other providers. Orchevia only reads there.
- **Outlook and Microsoft 365** ([guide](./docs/scheduling.md#outlook-and-microsoft-365)). New mails start a
  workflow, and a reply is prepared as a draft. Orchevia never sends from your mailbox. This was
  tested with a stand-in only, and needs a version that is
  [registered at Microsoft](./docs/microsoft-sign-in.md). Without that, the app says so.
- **See what is new in a folder or on a website**, without a workflow. Nothing is told twice, and a
  pause swallows nothing.

**Your AIs, wherever they are**

- **AIs that need no program** ([guide](./docs/agents.md#agents-without-a-program)): Claude, GPT, Gemini,
  Mistral, OpenRouter and 14 more with only a key, or a model on your own computer.
- **Agents of other systems** ([guide](./docs/agents-elsewhere.md)), made in Dify, n8n, Flowise, Langflow or
  Mistral, or any that speaks A2A.
- **Your workflows from other AIs** ([guide](./docs/use-from-other-ais.md)). Claude Desktop, Cursor, VS Code
  and others can start the workflows that you switch on for them. You still approve what asks you.
- **A second AI for when the first one does not answer**
  ([guide](./docs/agents.md#when-an-ai-does-not-answer)). Runs says who did the step and why.
- **123 app setups**, 30 of them new, and thousands more in the public registry of apps (MCP). Apps can
  use a saved key, and the newest version of MCP works.
- **Settings → Keys** keeps keys in the password store of your computer. Each one goes only to the
  websites that you allow.

**Trust it before you let it work alone**

- **Rehearse a workflow** ([guide](./docs/execution.md#rehearse-a-workflow)). It reads real data and asks the
  real AI, but holds back what would send or change something, and shows it to you.
- **Work alongside me** ([guide](./docs/work-alongside-me.md)). For a week, a workflow prepares in private what
  it would do while you go on as always. Then you compare.
- **Try a change on past work first** ([guide](./docs/execution.md#test-a-change-on-past-work)). See what comes
  out differently, then and now. What could not be tested says so and never counts as passed.
- **What it can touch** and **Check before running**
  ([guide](./docs/execution.md#check-before-running-v120)). Read by name what a workflow uses and what is
  missing, before it starts.
- **What may leave this computer** ([guide](./docs/security.md#what-may-leave-this-computer-v120)). Send
  everything a step needs, hide personal data first, or let nothing leave. Each AI step shows the
  exact text that the AI gets.
- **Approve the exact words** ([guide](./docs/execution.md#approve-the-exact-words)). Your yes sends the text
  that you read and nothing else. When something changed since, you are asked again.
- **Nothing is sent twice** ([guide](./docs/execution.md#sent-and-changed)). When an answer gets lost, Orchevia
  looks there, or asks you, before it does anything again. **Sent and changed** lists it all.
- **Let another AI check the answer** ([guide](./docs/second-opinion.md)). It must quote the texts. What stays
  open comes to you.
- **Correct it once** ([guide](./docs/execution.md#turn-a-correction-into-a-check-v120)). Turn a correction
  into a check, and every later answer is tested by it without an AI.
- **Approvals that learn** ([guide](./docs/execution.md#approvals-that-learn)). After three times yes in a row,
  the same approval can answer itself ten times.
- **Decide from the Inbox**, also on your phone, with the question and the exact text in one place.

**When something goes wrong, and afterwards**

- **A failed run says what went wrong and goes on** ([guide](./docs/execution.md#when-a-run-fails)). Finished
  steps are not done again. **Suggest a repair** lets an AI propose the smallest change.
- **Undo what a run did to your files** ([guide](./docs/execution.md#undo-file-changes)), all or only some,
  also without Git.
- **When Orchevia closes in the middle of a run**, the next start tells you what it was working on.
- **What is certain** ([guide](./docs/execution.md#what-is-certain-v120)) keeps what was really checked apart
  from what an AI only says, and marks what is out of date. Make a copy without private details to
  share it.
- **What it brought** and **What if** ([guide](./docs/what-if-and-benefit.md)). See the time and money that your
  workflows saved, with the runs behind each number, and what a change would do before you make it.
- **Does this step need an AI?** ([guide](./docs/execution.md#does-this-step-need-an-ai)) and **Compare AIs**
  ([guide](./docs/execution.md#compare-ais-on-the-same-past-work)) find a fixed rule or a cheaper AI that does
  your work as well. Nothing changes until you say so.

**Share, switch and install**

- **Share a workflow that shows that it works** ([guide](./docs/share-a-routine.md)), as one file with made-up
  examples. The other person tries it before connecting anything.
- **Import from n8n with a report** ([guide](./docs/integrations.md#bring-a-workflow-from-n8n)). Every node says
  whether it works the same. Nothing starts by itself afterwards, and you can compare the results
  with those of n8n.
- **Compare it yourself** ([kit](./comparison/README.md)): 18 cases with made-up files and a score sheet, for
  Orchevia, another tool or doing it by hand.
- **Install, update and recover** ([guide](./docs/install-and-recover.md)) on one page. When Orchevia cannot
  start with your data, a window says why and offers the way back.
- **Windows preview: Install and restart.** From this version on, a copy on Windows can install the
  next one itself. The notes of each release say whether its files are signed.

### Changed

- **Plain words everywhere**, for schedules, conditions, permissions, limits and the forms of steps.
  Conditions are sentences that you choose from lists.
- **The panel of a step shows what matters.** Everything else is under **More settings**. A problem names
  its step, and **Run** opens the first one that is not finished.
- **Add a step** asks what should happen next, and the new step connects itself.
- **Settings → Apps** is one page for business apps, mailboxes and apps for your AI. **Usage & costs** has
  three parts: costs, results and plans.
- What strangers wrote (mails, pages, titles) reaches an AI only as marked data, and a command only
  as one plain line of text. Scripts and programs that would read it as code are refused.
- An AI may read a file that you chose for a run, and that file only.
- A step that may have sent or changed something is not simply tried again after a failure. Orchevia
  looks first, or asks you. `git push` is repeated only with the same commits.
- n8n import makes real steps of web requests, feeds, waits, lists and chat messages.
- New schedules start switched on at 8:00 and catch up once when the computer was off.
- Lines on the map go around the steps, and all steps have one width.

### Fixed

- On a Mac, a step may ask to control another app, such as Finder or Mail. macOS refused without
  asking you.
- The `.deb` package no longer installs on systems that are too old for Orchevia, such as Debian 12
  and Ubuntu 22.04. It installed there and did not start. `apt` now says what is missing.
- Orchevia starts when the desktop cannot show its tray icon.
- Escape closes a question, such as “Delete this run?”, and counts as no.
- The limit for the cost of a run also holds between two tries of one step.
- A watcher of a repository also checks an AI step that works in the folder of the workflow. When
  that is another repository, the watcher says so and does not start.
- After **Arrange** from left to right, lines still left a step at its bottom.
- A tick box beside a long text is no longer squeezed on a phone.

## [1.1.1] - 2026-12-23

A release of fixes. There is nothing new to learn.

### Fixed

**Schedules, runs and backups**

- A schedule in the time zone of the computer follows it to another zone. Its next start
  stayed at the time of the zone before.
- A watcher that finds something while another run starts, or while an update installs,
  looks again after a moment. It waited for its whole interval and reported an error.
- A step that runs a workflow no longer keeps an old result when a step before it runs
  again, after a correction or in a recovery.
- A workflow started by another one uses the Git worktree of the nearest run above it,
  also when a run in between has none. When it works in two repositories that each have a
  worktree above, it stops with an explanation. It wrote to your own checkout of one.
- The canvas shows the last results of a run that ended, also when a reply comes late or a
  look fails.
- A backup with a folder watcher from another system can be restored. One such watcher
  stopped the whole restore.
- Cleaning up a worktree keeps finished packages, recordings and archives that Git
  ignores, also the ones under Cargo's `target` folder.
- A schedule form says when a cron line is wrong, and keeps its day and time fields while
  you type a time that is not complete yet.
- Paths given from a paired browser cannot start with a dash, which a program could read
  as an option.

**Connected devices**

- On a slow line, a large reply gets the time it needs. It was cut off after ten seconds and sent
  again, and everything after it waited.
- When the answer to an upload gets lost and you change the workflow meanwhile, the change
  follows as the next version instead of a conflict. A new workflow no longer gets a second
  online copy then.
- With no live connection, the computer asks the service less often while nothing happens. A
  paired browser does not look for news while its page is hidden.
- **Connected devices** lists the approved browsers first, each with its name, when it was
  last opened and when it was added. The choices sit next to each browser, and the list has
  the whole width.
- The buttons under **Alerts** and in other cards keep a distance on small screens.
- A message about what you just did stays until you do something else. The sync that
  followed removed it.
- When the alerts of this device or the shared reports cannot be read, the page says so and
  offers to try again.
- **What browsers did here** never shows the activity of one browser under the name of
  another.

**macOS**

- Orchevia opens on Macs where Safari is older than 16.4. The window could stay empty there,
  and before 15.4 some actions failed.
- **Quit** in the menu bar and ⌘Q ask first while runs are running, like Quit in the tray.
- Start at sign-in and in-app updates say when the app still runs from its disk image or
  the download folder, and ask you to move it to Applications.
- Hints for keys, notifications and sign-in items name the right place on a Mac.
- A step may name an output file in other letter case than on the disk.

**Windows preview**

- Time asleep no longer counts toward the limit of a step or of an app, as on the other
  systems.
- Install commands and sign-in hints work in PowerShell on a new computer, which blocks scripts.
  Each has a button to copy it.
- The links named `python` that only open the Microsoft Store no longer count as Python.
- Long paths in Git worktrees work.
- F5 and Ctrl+R no longer reload the window and lose what you typed.

### Changed

- The highlights on Home appear once for a minor version, not again for each patch.
- Before a release, GitHub's computers now use the finished app like a person, on macOS 15 and
  26, Windows Server and Windows 11: first start, every page, a run, an approval, quit
  and a second start.

## [1.1.0] - 2026-12-22

Install this version once by hand or with apt: versions 1.0.0 to 1.0.2 could not
check for updates. Later versions are offered in the app again.

### Added

**Start sooner**

- See a first result as soon as you open Orchevia for the first time. One button
  runs a ready sample that only reads: with a signed-in Claude Code or Codex it
  explains the folder you choose and its three next steps. Without AI it shows what
  changed in a Git project, or checks your computer. The screen says what will run,
  with which tool and on whose plan, before you click.
- Three templates under **Getting started**: **Explain a Project**, **What Changed
  in a Project** and **Check This Computer**.
- An install script for Debian and Ubuntu that you can read before you run it. It adds
  the signed package repository, so `sudo apt upgrade` updates Orchevia too.

**Drafts that know your setup**

- Drafting a workflow starts from what you already have: your apps and their tools, your
  other workflows, the programs on this computer and the kind of project in your folder.
  The AI gets names and short descriptions. Keys, addresses and file contents are left out.
- When one app, workflow or helper clearly fits a step of a draft, the preview has already
  chosen it and says so. You can still change it.
- While you type a goal, Orchevia shows workflows and templates that you already have for
  it, so you may not need a draft at all.
- The review of a draft lists example routes: the steps a run takes when all goes well,
  when a step fails, when a review gives no clear PASS or FAIL, and when a loop never
  ends. No step runs for this.

**AI tools, apps and models**

- 17 more app setups (MCP), 93 in total: HubSpot, Asana, Box, DeepL, n8n, WordPress.com,
  Shopify developer docs, Zotero, Chrome DevTools, Postman, SonarQube, Datadog,
  Elasticsearch, BigQuery, Kubernetes, Terraform Registry and Home Assistant. Setups that
  only read are marked **Read-only**.
- Five more AI CLIs, 36 in total: CodeBuddy Code, Command Code, Deep Agents Code, gptme and
  MiMo Code.
- New model suggestions: Claude Opus 5.6 and Sonnet 5.6, Gemini 3.8 Flash and the current
  Muse models.
- Orchevia remembers the last **Check setup** of each AI profile, with its time. It says
  **Check again** when the profile, its CLI or the signed-in account changed since.

**Build workflows**

- Run one workflow from another with the new step **Run a workflow**, once or for each item
  of a list. Fill in its inputs with the same variables as in other steps, and use its
  results in later steps. When an item fails, the step stops, or goes on and reports which
  items failed. Limits, cancelling and dry runs include the runs that a step starts.
- Give each run its own Git worktree: turn it on below the project folder in a workflow's
  settings. The run works in a separate folder with the last commit, so your own checkout
  stays as it is and several tickets can run at once. After the run, Orchevia removes the
  folder only when Git has all of the work. A failed run keeps it, so you can recover the
  run. With a list of tickets, each item can have a worktree of its own.
- Let an AI review decide with a strict condition: **is exactly PASS or FAIL**. Any other
  reply fails the step instead of picking a branch. New AI drafts use it. Conditions you
  already have do not change.
- An approval can show what it is about: its text takes variables, such as
  `{{input.ticket}}` or the result of an earlier step.
- Undo and redo changes to a workflow with two toolbar buttons, **Ctrl/⌘ + Z** and
  **Ctrl/⌘ + Shift + Z** (or **Ctrl + Y**).
- See earlier versions of a workflow under **History** in the workflow's menu. Look at one
  next to a list of what differs, then restore it or save it as a copy.

**Run and follow**

- Search every run by workflow name, input value or run ID, filter by status and workflow,
  and load runs older than the newest 100.
- A step that runs a workflow lists the runs it started, with their state and a button to
  open each one. When one of them needs an approval or an answer, the first run waits for
  it and then goes on by itself.
- Open **Other changed files** below a run's results to see what else changed in its
  folders while it worked.
- See the most AI attempts a run can make before you start it, counting every branch, loop,
  retry and workflow that a step runs. After three attempts with a reported cost on each
  model, the form also shows a cost range.
- A successful run always has a report. When its last step printed nothing useful, the
  report lists how each step ended. Orchevia builds this list without AI.
- Set a monthly budget for AI steps under **Usage & costs**. Orchevia tells you at 80 and
  100 percent, and can hold schedules and watchers with AI steps until the next month.

**Schedules, watchers and alerts**

- Run a weekly schedule on any set of days, in the time zone of a city you choose. When the
  clocks change, a time that does not exist that day runs at the first valid moment after
  it, and a time that exists twice runs once.
- Start a workflow when checks fail on a branch or on your own pull requests, when someone
  opens an issue, or when files arrive or change in a folder. A folder watcher needs no
  GitHub sign-in and can look every 30 seconds.
- Get approvals and failures on your phone (through the ntfy app), in Slack, Discord or
  Microsoft Teams, by email, or at any other webhook. Your computer sends them itself, and
  the addresses stay in its credential store.
- Start Orchevia when you sign in to your computer. With background mode on, it starts
  without a window and continues your schedules.
- Keep the computer awake while a workflow runs. Choose **As long as Orchevia is open** for
  schedules at night, or **Never**. The screen can still turn off.

**Your phone and other browsers**

- Pair a phone by scanning a QR code in **Connected devices**, then compare the numbers on
  both screens. No code to type.
- Choose what each phone or browser may do: **View only**, **Run and approve** or **Full
  control**. Change it at any time. The computer checks every request.
- Get an alert on a paired phone or browser when a run needs you or fails, also while the
  page is closed. Your computer encrypts each alert for that browser. No extra app is
  needed. Try it with **Send a sample approval**.
- See what each browser changed, ran or approved here in **What browsers did here**. The
  list stays on this computer for up to 90 days.
- Share a run report with a link. In **Runs**, choose **Share report link**, see exactly
  what will be shared and choose 1, 7 or 30 days. Anyone with the link can read the report,
  without an account. Your computer encrypts it, so Orchevia cannot read it. Delete a link
  at any time. This needs a connected computer.

**Terminal, teams and backup**

- Run a workflow from the terminal with `orchevia run "Weekly notes"`, and see your
  workflows and runs with `orchevia list` and `orchevia status`. This also works without
  a display, and has [exit codes and JSON output](docs/command-line.md) for scripts.
- Keep a team's workflows [in a project folder](docs/project-workflows.md), for example in
  Git. **Save to project folder** writes a file that gives small differences. **Open from a
  project folder** shows what is new or changed, and never replaces your version without
  asking.
- Run such a file without importing it: `orchevia run --file <path>`. Orchevia shows what
  the file does, and asks you to trust it first and again after each change.
- Save everything to one backup file and restore it, also on another computer. Orchevia
  checks the file first, keeps a copy of what it replaces and leaves schedules switched
  off. It also makes a copy before each update.

**Windows preview**

- A preview for Windows 11 on computers with an Intel or AMD processor. It installs for
  you only, without an administrator. Runs, schedules, watchers and `orchevia` in a
  terminal are tested on GitHub's Windows computers. Notifications, the tray icon and
  connected devices are there too, but nobody has tried them on a real computer yet.
  Steps that use `bash`, `sh` or Git need Git for Windows, and Orchevia says so when it is
  missing. The installer is not signed, so Windows may show a warning. Read
  [how to install it, what differs and what was not tested](docs/windows.md) first.
- Install commands and most example paths fit the computer that runs your workflows, also
  when you use it from a browser on another system.
- When a release has no installer for Windows, Orchevia says so there instead of offering
  the update.

### Changed

- A new browser that signs in to your account now waits until you approve it on the
  computer. Both screens show the same code to compare. Before, a fresh sign-in was enough.
  Browsers you already use keep their access.
- The setup questions no longer come first. Answer them when you want, from the first
  screen, **Get set up** on Home or **Settings → General → Run setup again**. If you already
  went through setup, nothing changes for you.
- Drafts are ready sooner. Orchevia remembers the tools of your apps for a day, or for 30
  days when your goal is not about the app, and starts at most four apps for one draft.
- When a draft has a mistake that Orchevia can describe, it asks the same AI once to correct
  it before you see the preview. A correction that drops a step or an approval is not used.
- Orchevia contacts the workspace service far less often with **Full workspace** while
  nothing changes. Changes and requests from the web still arrive within seconds. A single
  browser without a live connection may wait up to 15 seconds for its first answer after a
  quiet period.
- The workspace opens without waiting for the tool and GitHub sign-in checks. They finish in
  the background.
- The **Ticket to Draft PR** template gives each run its own worktree, and asks for an
  optional setup command such as `npm ci`. Workflows you already made stay as they are.
- Before you delete a workflow, Orchevia names the other workflows that run it. Before you
  delete runs, it names the worktree folders that may stay.
- A schedule or watcher also checks what the workflows below its workflow may do. If one of
  them changes later and may do more, it stops until you review and save it again.
- **Your plans** suggests the current plan names: Claude Pro, Max, Ultra, Team and
  Enterprise, and also ChatGPT Go. The cost guide says how Claude steps are billed when you
  sign in and when you use an API key.
- The report of a dry run says that its results are simulated, also when you copy, save or
  share it. The report of a test command also has what the test runner wrote to stderr.
- Cursor CLI is found under its new name `cursor-agent` first. The install command for Grok
  and OpenCode follows their new addresses, and model lists work with OpenCode 2.
- On a phone, **Runs** shows the list or one run, with the question of an approval next to
  its buttons. Buttons and switches are easier to tap, and cards are only as tall as their
  text.
- An unknown argument, such as `orchevia --verison`, shows a short error instead of opening
  the app. A workflow file with a step type that this version does not know is refused with
  a message to update Orchevia.

### Removed

- The preset for the Continue CLI, which is no longer developed. A profile that uses it
  keeps working.

### Fixed

- Check for updates again from the installed app. Versions 1.0.0 to 1.0.2 could not reach
  GitHub, so they never offered a newer version.
- Show PDF previews in a run's Files panel. The app's content policy blocked every one of
  them.
- Keep answering the web when a page reads something while the desktop syncs. The two could
  wait for each other. Then the web showed the computer as offline and **Connected devices**
  stopped responding until Orchevia was restarted.
- Run a synced workflow from the desktop when the workspace service cannot be reached or
  access was revoked. A known conflict between versions still has to be resolved first.
- Offer **Use newer version** and **Keep mine as a copy** when a workflow was also saved
  somewhere else. Retry save could never succeed there.
- Codex steps that lose the connection and recover no longer count as failed. A failed Codex
  turn now follows the step's failure route instead of stopping the run.
- Keep the question settings of generated workflows. Settings that a draft asks for and
  Orchevia does not support are listed in the preview.
- Refine keeps a step's memory and publishing settings, and no longer reports a changed
  workflow when only the order of its settings differs.
- Wait for the first look at the installed AI tools before generating a workflow, instead of
  reporting them as missing.
- Grok also installs a program with the name `agent`. Orchevia no longer shows Cursor CLI as
  installed because of it, and a Cursor profile that uses the old name `agent` stops with a
  clear message when that name is a link to Grok.
- End browser access that you withdraw on the web at once, also when the rest of that sync
  fails. Disconnecting a computer while the service does not answer is finished later.
- Confirm the latest version before a browser starts a schedule with **Run now**, as for
  other starts from a browser.
- Do not reopen the credential store's password prompt after you close it. Choose
  **Reconnect** or **Sync now** to be asked again.
- Say when a wrong clock on this computer or in the browser is the reason that pairing, a
  secure connection or a request from the browser fails.
- Stop asking repeatedly about a new browser that this computer cannot add.
- On a phone, long inputs no longer push the template cards off the side of the screen.

## [1.0.2] - 2026-12-21

The v1.0.1 release stopped at version validation before building installers.

### Fixed

- Open long workflows at a readable size on small screens. Switch between
  Graph, Steps and Details without changing the saved desktop zoom.
- Keep workflow controls accessible on narrow screens, match the canvas to
  the selected theme and place new steps in the visible area after panning.
- Separate run history from the selected run with a divider that follows the layout.
- Show confirmation prompts even when you act as soon as the workspace opens.

## [1.0.0] - 2026-12-18

### Added

- Allow signed-in browsers to use Full workspace with independent keys.
  Review and revoke browsers individually or pause new ones. Existing
  single-browser grants stay limited until you include other browsers.
- Keep run details in place while their saved workflow and steps load.
  Refresh Your work when another device saves the profile.

- Use the desktop editor, runs, automations, AI agents, apps, tools, playbooks,
  memory and usage views in a paired browser with **Full workspace**.
  A separate permission lets selected workflows accept run inputs and options.
  Review and revoke both on the computer under **Connected devices**.
- Choose automatic sync or specific workflows when pairing. Review shared
  outlines, sync appearance and transfer setup using a private recovery key.
  Allow one-click web starts for selected workflows across restarts.
  With limited sharing, schedule controls, cancellations and approvals need temporary access.
- Reconnect paired computers automatically, including older pairings.
  Keep selected workflows up to date after edits unless sharing one version.
- Keep successful runs and routine schedule starts out of notifications.
  Timing now combines live activity, durations and step links in one view.
- Update linked workflow layouts in place. Compare changes, apply them to the
  current workflow or restore a previous version from history.
- Open shared encrypted reports automatically in the paired browser.
  Compare numbers once on desktop and web. Existing users can pair a
  browser without disconnecting or losing sync permissions.
- Connect to [Orchevia Web](https://orchevia.dev/) from the official installers. Choose which workflow outlines and run summaries to share, compare
  incoming drafts and save a separate copy. Only a locally approved decision
  tree can answer a remote check. Source builds default to offline.
- **Connected devices** lists which workflows share progress for new runs
  and warns when updates are delayed. Sync prioritizes active runs and
  recent completions across the workflows you share.
- Review sync status, browser access and encrypted reports in the redesigned
  **Connected devices** section. Follow live steps over an encrypted connection
  while edits and offline changes retain their delivery history.

### Changed

- Step cards, Activity numbers and Timing bars use each workflow node's color.
  Status labels still show the outcome. A LIVE badge also appears beside the
  selected run's title while the run is active.
- Follow active work from Home, the Runs count and the workflow list.
  Removed the extra strip across the top of the workspace. Workflows without
  inputs start in one click. Use **More workflow actions → Run options** to
  review limits or choose a memory first.
- Share the logo-derived blue-violet palette and dropdown styling with the web workspace.
- Home shows a workflow count alongside run metrics and graph previews for
  recently edited workflows. Home and Templates lead with pull request review
  and bug investigation. Templates also offers **Start from scratch**.
- Leave space for overlay scrollbars in run details, reports, step results,
  multiline fields and lists.

### Fixed

- In Full workspace, open **Account & sync** from Home or the sidebar to
  see your account and sign out. When your computer is offline, Runs shows
  the last known status. Live progress and upcoming schedules return when
  your computer confirms them.
- MCP connections now report the installed application version when they start.

## [0.8.0] - 2026-12-14

### Added

- Compare installed versions of built-in AI CLIs. Refresh detection to see
  models and native reasoning levels reported by Codex and Claude Code.
  Check a specific executable without changing the automatic choice.
- Review file and tool requirements, profile conflicts and failure routes
  before scheduling a generated workflow. The preview flags publishing steps
  that a failed prerequisite may leave reachable.
- Follow generation stages, time since the last activity and per-attempt
  timing. Cancel a draft and retry with the same request.

### Changed

- New helpers leave effort to the CLI. The profile editor shows the native
  argument for an explicit level. Existing choices remain saved and
  incompatible levels are flagged for review. Muse Code supports explicit
  reasoning effort.
- **Start run** and **Dry run** keep the workflow name visible above the form.
- Page headings share a short entrance. Cards appear together and stay
  still when a list changes.
- Generation reuses profile and preference reads, omits empty profile
  metadata and skips unrelated app checks when rearranging an existing graph.

### Fixed

- Deleting a saved template keeps the library in place while cards resize.
- The weekly CLI canary checks Codex events and session resume again after
  Codex 0.177.4 began stopping at sign-in.

## [0.7.6] - 2026-12-13

### Added

- Set up the same roles on each selected AI. Review the model for each job
  and choose a matching profile first in templates, workflow steps or Playbooks.
  The profile editor suggests a name as you choose a job and provider.
- New Codex helpers use `gpt-6.3-astra`, also available in **Known models**.
  Saved profiles keep their current model.

### Fixed

- Dialogs open over the whole window, even from a scrolled Settings page.
  Long forms keep the title, close button and main actions visible while you
  scroll the fields. Scrolling at either end leaves the page behind in place.
- Each Settings tab has space below its heading and actions.

## [0.7.5] - 2026-12-12

### Added

- **Activity** shows parallel work, waits and links to step details. **Timing**
  keeps the shared time axis and individual attempts.
- Save input overrides on each schedule or watcher. Reset to workflow defaults,
  see trigger values and review risks directly below the schedule.
- Choose profile speed separately from reasoning effort on supported Claude Code
  and Codex installations. Check availability before requesting Fast.
- Search 32 AI tools in setup, copy install and sign-in commands where
  available, or try a local sample without an account. The wizard offers a
  text-only starting point for Ollama and LLM.
- Describe a profile’s specialties with **Best for** and set a preferred
  profile for any of 11 roles in Playbooks. Review each new AI step and
  select compatible connected apps in the proposal.
- Five templates bring the library to 36. Try **Notes to a Follow-up Email**,
  **Motif · Local change report**,
  **Motif · AI briefing**, **Release highlights** or **Triage a failing build**.
  Microsoft Learn and OpenAI Docs bring the MCP catalog to 76 setups.
- Release maintainers can opt in to Developer ID signing, notarization and
  verification for both macOS builds.

### Changed

- Setup respects the chosen AI, including custom presets. Missing roles on a
  custom drafter reuse that profile. A lone connected app is no longer
  assigned to new ticket and tool steps automatically.
- Templates opens with a local approval sample and a follow-up email. Start
  a draft from an unmatched search. Check the apps available to each step
  and choose profiles manually if the defaults cannot load.
- New requests start without inputs, branches or folders from unrelated
  drafts. Review helper changes during refinement. See the full request
  limit before a repair, including its notes.
- The workflow minimap shrinks in narrow editors and remembers when you hide it.
- Runs lists attributable outputs only. Preview and **Save a copy** use the same
  checks. Explicitly return requested logs, patches, images or JSON files.
- Drafts and refinements ask for evidence and next actions. Run reports make
  links and item outcomes easier to read and preserve the original output.
  If the run finishes before its last steps load, the report waits for them.
- Search configured and missing providers separately from CLI discovery.
  Settings puts section actions below the tabs. Cards align across rows, and
  disclosures stay next to their controls. General keeps setup and help actions
  visible in shorter windows.
- The README, website and guides show the current desktop interface, including
  Activity, Timing and per-schedule inputs. Playbooks now uses the **Refine**
  label. General explains what stays local and when a provider may receive data.
- The website offers full-size screenshots, loads smaller previews where
  appropriate and keeps the interactive workflow demo within narrow screens.

## [0.7.4] - 2026-12-11

### Added

- Set monthly, pay-per-use, or free/local plans for detected and configured AI
  CLIs. Usage filters support individual CLI presets and custom profiles.
  Older attempts without a clear billing identity stay unassigned.

### Changed

- Settings groups AI profiles under their CLI in one searchable view. See
  installation and setup status, refresh detection, and jump directly to a
  plan. Settings tabs wrap in narrow windows.
- Usage & costs puts estimated plan cost and CLI-reported API value side by side.
  Workflow drafts show their proposed steps up front, and Runs puts the full
  report action above the preview.
- Run files show workflow outputs first. **Show all files** reveals queue files
  and logs. Files in `outputs/` appear by default even when their names match
  those internal formats.

## [0.7.3] - 2026-12-10

### Fixed

- macOS CI and release builds retry bundling once when `hdiutil create` reports
  a busy resource. The retry reuses the compiled binary and runs the usual
  signing and launch verification.

## [0.7.2] - 2026-12-10

The v0.7.1 release stopped at version validation before building installers.

### Fixed

- Pages refreshes Ubuntu package indexes before building the signed APT repository
  for Debian and Ubuntu updates.
- The app manifests and installer metadata match the v0.7.2 release tag.

## [0.7.0] - 2026-12-10

Review a workflow draft or refinement before applying it. Linux AppImages launch on
Debian 13 again, and the Known models controls fit narrow windows.

### Changed

- **Assist** is now **Refine**. It names new step types and calls out prompt and
  command edits. Canvas moves appear as one item, with full details under
  **Exact changes (JSON)**.
- Proposals open in a focused review view with the apply action in view.
  **Edit request** returns to the original instructions. Review new workflows
  with **Exact draft (JSON)**.
- **Try First Workflow** on Home opens the account-free starter.

### Fixed

- Linux release packages build on Ubuntu 24.04 so the AppImage does not pick up
  a newer glibc requirement when GitHub changes its default runner.
- **Known models** keeps the **Add** button on one line at narrow window widths.

## [0.6.1] - 2026-12-08

A clearer Settings, apps and AI CLIs with their logos, workflows that bring
their own AI helpers, keyboard shortcuts and a friendlier setup.

### Added

- **Apps with their logos.** Settings → Apps (MCP), the AI CLI cards and
  Tools & folders show each service's brand mark (from Simple Icons, CC0);
  brands without one there get their initials on their own colour. Popular
  apps (Google Workspace, GitHub, Slack, Notion, Jira, Microsoft 365, Linear,
  Figma…) are one click from a filled-in server form until you add them.
- **Workflows that name a helper you lack.** Pasting a workflow into **Edit as
  JSON**, or importing one, no longer stops at "No Agent Profile named …". A
  step whose helper is missing falls back to its role (or the role its helper's
  name says, such as "Claude Code — Analyst"), and Orchevia offers to create
  the missing helpers for the AI CLI you use.
- **Keyboard shortcuts.** Ctrl/⌘ + 1–5 open Home, Workflows, Templates, Runs
  and Automations, Ctrl/⌘ + , opens Settings, and **?** lists every key. The
  list is also in Search and on Settings → General.
- **What's new on Home.** After an update, Home shows a short card of what
  changed, each item one click from its page, until you close it.
- **Setup recommends AI helpers.** When you tick no workflow or automation in
  setup, it recommends creating your AI helpers instead, and asks before you
  leave the step without them.

### Changed

- **Settings, rearranged.** Settings now looks like every other page: the
  header with the page's actions, then its tabs. **General** opens on Orchevia
  itself (version, update state, Guide, Keyboard shortcuts, Report an issue),
  then Updates, Your work, Appearance and Diagnostics. Agent permissions,
  abilities and the setup check moved to **AI agents**. The old Connections &
  tools page is now **Apps (MCP)** and **Tools & folders**; messages that
  pointed to it name the new place.
- Pages fade in, the sidebar marker grows into place and cards lift under the
  pointer. Reduced motion turns all of it off.

### Fixed

- **Guide** in Settings (About, now on General) opened nothing ("Only
  Orchevia's own GitHub pages can be opened"): links to a section of the
  repository page are allowed now.

## [0.6.0] - 2026-12-08

Setup made for your work, short results with tables, seven everyday templates,
Settings behind a gear, and more AI CLIs and MCP setups.

### Added

- **Setup that asks what you do.** The setup opens with your kind of work
  (developer, CTO, CPO, YouTuber, travel agent or tour leader, coach, a local
  business and more), what you want help with and the apps you use. If you ask,
  **Suggest from my history** reads your past requests to Claude Code, Codex and
  Gemini CLI (and, if you tick it, your terminal history) on this computer and
  counts their topics to guess it; nothing is sent anywhere, and only the
  answers you confirm are saved. It then makes AI profiles for the
  subscription you have (Claude, ChatGPT, Gemini, Copilot, Cursor or Meta AI),
  explains what a CLI is with the install command and the sign-in for yours,
  adds the ready-made workflows that fit (wired to those profiles, and to your
  project folder for the code ones if you choose it), and lists
  ideas your own AI can turn into a workflow in a few minutes. Open it again
  from **Settings → General** or the command palette.
- **For you on Home.** The workflows and ideas that fit your work, one click from
  a draft.
- **Short results.** A run's last AI step (the one that leads to the end, with
  no other step right after it and no step reading its reply) is asked to end
  with a `## Result` section: the outcome in bold, at most five points and a
  Markdown table when it compares or lists things. Runs shows that part first
  in the Report; **Open full report** keeps the whole reply. Steps whose output
  a condition or a later step reads keep their exact prompt.
- **Seven everyday templates.** **YouTube Video Kit** (research, script with
  B-roll cues, titles, description, thumbnails), **Content Calendar for a
  Month** (pillars, calendar.csv and every caption), **Trip Itinerary and
  Budget** (sourced research, day-by-day plan, budget.csv), **Weekly Briefing
  from Your Notes** (paste notes or pick a file), **Product Spec from an Idea**
  (asks you first, then a team review), **Customer Reply Drafts** (triage table
  and ready-to-paste replies) and **Training Plan** (week by week, checked for
  load and recovery). Templates has a new **Business & daily work** kind.
- **Six more AI CLIs (32 in all).** More AI CLIs prefills Continue, Letta Code,
  Pi, Hermes Agent, Devin CLI and OpenClaw.
- **Nineteen more MCP setups (74 in all).** ClickUp, Trello, Calendly, Granola,
  Fireflies and Excel workbooks; a new **Business & sales** group with Attio,
  Pipedrive, Klaviyo (read-only), Google Analytics (read-only), Square and Xero;
  a new **Travel & sports** group with Kiwi.com flights, Airbnb search and
  Open-Meteo weather (no account) and Strava; YouTube transcripts, DuckDuckGo
  search and Apify. Setup suggests the free ones that fit your work.

### Changed

- **Settings behind a gear.** The sidebar keeps Home, Workflows, Templates, Runs
  and Automations; **Settings** holds General (theme, your work, setup), **AI
  agents**, **Connections & tools**, Playbooks, Memory and Usage & costs, with
  tabs at the top. Messages that pointed to Agents or Environment now say where
  to look in Settings.
- **Generate and Assist** have one **Who drafts it** choice: one of your
  profiles or an installed AI CLI. Generate remembers your last choice.
- **Workflows toolbar.** Samples, Save as template, Import / Export, Edit as
  JSON, Usage limits and Delete moved into a **More** menu you can use with the
  keyboard.
- **Setup steps** show one active indicator instead of a bar and an outline.

### Fixed

- Choosing Claude to draft a workflow could still draft with a Codex profile:
  the chosen AI is now always the one that drafts.

## [0.5.3] - 2026-12-03

Answer an AI step's questions one at a time in Runs, see only the AI CLIs you
have, and more AI CLIs, templates and MCP setups.

### Added

- **Questions before a step starts.** Turn on **Ask me questions before
  starting** on an AI step, as for a skill or plugin that interviews you before
  it works. When the AI needs choices only you can make, the run waits and Runs
  shows its questions one at a time: pick an option with a click or its number
  key, choose several where it allows, type your own answer, or **Let the AI
  decide**. **Review & send** lists every answer with **Change**, and the step
  runs again with your answers. A step asks up to three rounds by default
  (**Question rounds**, 1 to 10); the last one is told to decide anything still
  open. The run list, Home, the Inbox and a desktop notification say when a run
  has questions for you, and each step card keeps the questions and answers.
- **Three templates that ask first.** **Use a Skill That Asks You First** runs a
  skill or plugin that interviews you, then plans and does the work; **Write
  Anything After a Few Questions** asks about audience, tone and must-haves
  before drafting, and a reviewer checks the draft against your answers; **Plan
  a Feature With Your Answers** asks about scope and edge cases before the plan
  you approve.
- **Six more AI CLIs (26 in all).** Agents → **More AI CLIs** prefills Augment
  Auggie, Cline, JetBrains Junie, Atlassian Rovo Dev, Qoder and Kilo.
- **Twelve more MCP setups (55 in all).** Airtable and Intercom; Miro and
  Mermaid Chart in **Media & design**; Perplexity; PostHog, Neon, MongoDB and
  Grafana, which open read-only; Obsidian and Time (no account); and Webflow.

### Changed

- **+ New profile lists the CLIs you have.** It offers the AI CLIs found on this
  computer, built-in or from More AI CLIs, and always Custom CLI for any other
  program. A CLI found under its older program name (`cursor-agent`,
  `qodercli`) is set up to run under that name.
- **Templates prefer profiles that can run.** When several profiles take a kind
  of work, templates and generated workflows use one whose CLI is installed, and
  a template's role pickers mark a profile whose CLI is not found. A profile you
  chose for a role stays chosen. Agents suggests a profile for a role that only
  a missing CLI holds.
- **Switching a profile's CLI** clears its program, extra arguments, skills and a
  model the new CLI does not list, and an unsaved profile with a generated name
  takes the new CLI's name.

### Fixed

- New profiles, suggested profiles and a second server from one MCP setup no
  longer take a name another one already uses; they get "(2)", "(3)".
- The "setup needed" list after using a template is shown again: it closed with
  the Templates page.
- Changing which profile takes the Workflow generator role was recorded under the
  wrong preference, and changes to roles no preference sets were recorded at all.
- Runs no longer opens the feedback form on a step that cannot take feedback,
  and a slow, older feedback list no longer replaces a newer one.
- The browser preview counted every agent row toward the attempt limit; it now
  counts only dispatched attempts, like the app.
- MCP server errors read the same in the browser preview as in the app.

## [0.5.2] - 2026-12-02

Files of any type with a Browse button, profiles named for the work they do,
and more AI CLIs and MCP setups.

### Added

- **Browse for a file.** A workflow input can ask for a file or a folder
  (Start step → input → **Asks for**). The start form then shows a **Browse…**
  button that opens the system picker for any file type, and a pasted path in
  quotes or a `file://` link from a file manager becomes the plain path. A run
  spells out `~/` and refuses to start when a full path names nothing, instead
  of failing at its first step.
- **Profiles for every kind of work.** Writer, Researcher, Analyst and Designer
  join the roles, and every role has a name that says the work rather than
  code: Planner, Maker, Quick reviewer, Thorough reviewer. The setup wizard
  and a new **Agents → Profiles for every kind of work** section add the
  missing ones on the CLIs you have (Codex is the Designer, for its image
  tool). Until you add them, writing, research, data and image steps keep
  using your Maker (implementation) profile, so nothing changes for existing
  setups.
- **Pick the profile for each kind of step.** A template's **Use** dialog lists
  each kind of step with the profile it will use, and any profile can take any
  of them: Claude Opus can make the images, Codex can write the post. Profile
  pickers show each profile's CLI and model.
- **More AI CLIs.** Agents → **More AI CLIs** prefills Ollama (local models, no
  account), LLM, Crush, Factory Droid, Mistral Vibe, Kimi Code and Grok Build,
  next to the seven from before. Model suggestions now cover Claude
  (Opus/Sonnet/Haiku 5.5, Fable 5.2), Codex (GPT-6.2 Sol and Astra), Gemini CLI,
  Antigravity and OpenCode.
- **Fifteen more MCP setups (43 in all).** MarkItDown (PDF, Word, PowerPoint,
  Excel, images and audio as Markdown) and Pandoc for documents; Hugging Face,
  Canva and Replicate in a new **Media & design** group; Exa (no account),
  Firecrawl, Tavily, arXiv, Wikipedia and Google Maps for research; Todoist,
  monday.com and Zapier; and Vercel.

### Changed

- **Templates read any document.** Translate a Document takes Word, PDF, HTML,
  OpenDocument, EPUB and subtitles as well as Markdown and text, and writes
  each translation in the original's format, or Markdown for a PDF or Word
  file. Spreadsheet Insights reads Excel, OpenDocument and JSON as well as CSV.
  Social Video Cuts takes any video FFmpeg reads. Meeting Notes to Actions can
  read a transcript file (subtitles, text, Word or PDF) instead of pasted notes.
  All of them ask for the file with Browse.
- **Templates give each step to the profile for its work.** Blog Post, Launch
  Kit and Translate use the Writer; Research Report the Researcher; Spreadsheet
  Insights the Analyst; Images from a Brief the Designer. The workflow
  generator is told what each role is for, and that inputs can ask for a file.
- **Notion connects to Notion's hosted server** with browser sign-in. Its local
  server is no longer maintained; a server saved from the old setup is offered
  the update in Environment.
- **MCP Tool values take the type the tool asks for.** Values are still typed
  as text, but a tool whose input schema asks for a number, true/false, a list
  or an object now gets `5`, `true`, `["a","b"]` or `{"k":1}` as that type,
  and one plain value as a list of one. Before, every value arrived as text,
  so tools with a count, a flag or a list of URLs could not be called.

### Fixed

- **Ticket steps on the Jira & Confluence setup.** They sent the issue key as
  `key` and `issueKey`, but that server's `jira_get_issue` asks for
  `issue_key`, so loading a ticket failed. A Ticket step now sends the key
  under the name the tool declares.
- **Social Video Cuts** writes each cut to a new file and renames it into
  place, so an earlier cut picked as the video is never cut down to nothing,
  and it refuses to write through a link.
- **Setup wizard.** Trying **Create recommended profiles** again after an
  error no longer saves the profiles that did save a second time, and the
  workflow assistance profile you picked no longer goes back to the saved one
  when the wizard re-detects tools or changes permissions.
- **Custom CLIs and long prompts.** A prompt over 120 KiB for a Custom CLI
  profile now gets the same clear message as the other CLIs that take the
  prompt as an argument, instead of failing to start.
- **Drafted inputs.** A drafted workflow input with a setting that cannot be
  kept loses only that setting, not its help text and choices as well.
- **Importing workflows in the browser preview** accepts every role, as the
  desktop app does.

### Dependencies

- Refreshed within their ranges (Vite 8.4.1, webkit2gtk-rs 3.1, rustls 0.23.47,
  jiff 1.1).

## [0.5.1] - 2026-12-01

The Files panel shows what a run made for you, and nothing else.

### Fixed

- **Release publishing.** Tauri 2.13 keeps its own linuxdeploy tools, which are
  AppImages too, next to the Linux package, and the release workflow staged one
  of them instead of Orchevia's AppImage. The checksum check stopped the
  release, so the first v0.5.1 run published no files. Staging now takes
  exactly one package from the top of each bundle folder and fails on any other
  count, and the checksum step lists what it found.

### Changed

- **Quieter run Files.** Runs → **Files** leaves out what nobody needs to see or
  download: the copies of your own files that “Copy the file in” steps put in
  `inputs/`, package-manager lock files, and editor, download and compiler
  leftovers (`*.tmp`, `*.swp`, `*.part`, `*~`, Office `~$` lock files, `*.pyc`).
  In a Git repository, files that match the last commit (a config file a Docker
  step wrote again unchanged, or work the run committed) stay out, and so do
  ignored logs, caches and build output; ignored documents, media and reports
  (CSV, text, HTML, captions), such as a report in an ignored `reports/` folder, are
  still listed. Each step's folder keeps its own rules, so an output folder kept
  out of the repository lists as before, and so does anything Git cannot answer
  for. A run that made nothing worth showing has no Files panel. Orchevia asks
  Git only about the files it found and never takes Git's index lock, so a step
  committing at the same moment never waits.

### Dependencies

- Tauri 2.13 (wry 0.58, tao 0.38, tauri-plugin-dialog 2.9, webkit2gtk-rs 3.0).
  Linux builds still use WebKitGTK 4.1, libsoup 3 and GTK 3, so the packages to
  install and the distributions that run Orchevia are unchanged.
- npm packages refreshed (minimatch 11.0.10); `plist` 1.10.5 shipped in 0.5.0.

## [0.5.0] - 2026-11-30

Runs remember what earlier runs did, setup connects everything in one place,
and every page uses the whole window.

### Added

- **Memory between runs.** A memory is a named, local notebook of what runs
  did, such as “Epic PAY-120”. Pick one when a run starts, or give a workflow
  one in its settings (`Epic {{input.epic}}` keeps one memory per epic or
  ticket, and a blank input means none). Every AI step of a run that continues
  it reads a bounded section with the summary, the newest runs in full and older
  ones shortened to one line each (the newest run is never reduced to a line).
  When the run ends, Orchevia adds its notes: the inputs, each step's latest
  result, the files agents changed and the links that came up, with tokens and
  keys scrubbed. Validation warns when a workflow's memory name uses a variable
  runs cannot fill in. Dry runs never read or write
  memory, a recovered run reads what the failed one read, and a step can leave
  the memory out of its own prompt.
- **Automatic compaction.** Each memory has a budget (2,000–32,000 characters a
  run reads, 8,000 by default). Give it a summarizer profile and, once its runs
  outgrow the budget, that CLI folds the older ones into the summary (one short
  prompt on your plan), as AI tools compact a long conversation; the newest two
  runs always stay as they are. The summarizer only writes text: no permission
  bypass, no tools or MCP servers for Claude Code, a read-only sandbox for Codex. Without one, older runs are shortened to a line.
  A failed summary is shown on the memory and never stops a run.
- **Memory page.** Lists memories with their runs, an editable summary, the
  budget, the summarizer, what the next run reads, and **Fold older runs in
  now**. Runs show the memory a run continued, and **Add to memory** puts any
  finished run into one, so the next run knows what it did.
- **Setup wizard does the setup.** A progress list you can jump through;
  install commands with a Copy button; GitHub checked again in place; MCP
  servers added from the 28 ready-made setups and checked without leaving the
  wizard; the workspace folder and desktop alerts; and a last step that opens
  the First Workflow, drafts a workflow from a sentence or browses the
  templates. Agents, Environment and Automations keep the full settings.
- **Links open.** Links in agent output, run reports and file previews open in
  your browser or mail app after showing the address (http, https and mailto
  only). Before, clicking them did nothing in the desktop app.
- **A warning for run data inside a shell script.** `{{node.…}}` or
  `{{ticket.…}}` inside a `bash -c` (or `sh`, `zsh`…) script would let a
  ticket's text or an agent's reply run as commands; validation now says so
  and shows how to pass the value as an argument instead.

### Changed

- **Every page fills the window**, like the Workflows editor, with the same
  24 px gutter. Before, pages stopped at 1,360 px and were centred. Grids add
  columns on wide windows, Home's kinds of work share their row, and an agent
  profile's status sits under its name so long names no longer wrap.
- **Quitting asks first while runs are running.** Closing the window or the
  tray's Quit used to stop running steps without a word; the app now asks
  (closing again goes through, so a stuck window can still close).
- **Save as .md** for run reports opens the system's Save dialog and says where
  the file went (the download it replaced did nothing in the desktop app); an
  existing file is replaced only once the new one is fully written.
- **Deleting a workflow** removes its schedules and watchers, which could only
  fail from then on; the confirmation says how many.
- **Pause notices say why:** a spend limit, the agent attempt budget or
  feedback, instead of always “waits for approval”.
- Removing a workflow input that has a default, choices or help text asks
  first. A cleared step label falls back to the step's kind. Schedule previews
  show local time. **Run now** starts one run per press.
- Dependencies refreshed. Tauri's npm packages stay on 2.12 to match the Rust
  crates until the dialog plugin supports Tauri 2.13.

### Fixed

- After **Add** or **Duplicate**, pressing Delete or Backspace removed the step
  selected before instead of the new one. A step picked with the keyboard is
  now the one the inspector shows and Delete removes.
- **Wait for CI** accepts a PR number written as `#42`, and a `prNumber` that
  is not a number fails the step instead of checking the local commit.
- A step that finished in the last moment before its timeout was killed as
  timed out and retried.
- The inspector could show another step's command preview.
- In dialogs, Tab skipped a closed section's heading and could land on fields
  hidden inside it, so focus got stuck before Start run.
- Playbooks dropped unsaved edits when the repository path changed; it now asks
  first. The JSON editor asks before closing with edits.
- A run that is running or paused no longer offers a delete button that could
  only fail. Opening a deleted run from the command palette says so.
- **How to update** on the update banner opens Environment at its Updates
  section instead of the top.

## [0.4.1] - 2026-11-27

Home becomes a dashboard, and every page uses the same layout.

### Added

- **Home dashboard.** Under the goal box, a line says what is running, what
  waits for you and what starts next. Four figures follow: runs over the last 7
  days (against the 7 before, with a small chart), success rate, run time and
  this month's estimated cost on your plans (without plans it says so; the API
  value never stands in for a cost); each opens the page it comes from. They
  count every run in the window, however many there are. **Running now** shows
  each run in progress with its current step and a progress bar, and runs that
  still work or wait stay on Home however many newer runs there are. **Needs you**
  puts runs waiting for a decision first, then unread Inbox entries that ask for
  something, then failures from the last 24 hours that were not run again, each
  run listed once, with links to the rest in the Inbox or Runs. **Up next**
  lists the next schedules and watcher checks (a slot that has passed reads
  "due now"). **Activity** charts the last 14
  days of runs by outcome, and **Usage this month** (UTC, as on Usage & costs)
  shows the estimated cost, the API value the CLIs reported, agent attempts,
  tokens (unknown or partly reported when CLIs do not report them) and the
  workflows with the most agent attempts. Opening a run that no longer exists
  says so. Your workflows are cards with
  their last run and a **Run** button. A fresh install shows the setup steps
  instead of empty figures.
- **Running count in the sidebar.** Runs shows how many runs are running now,
  on every page (a pulsing dot when the sidebar is collapsed), older runs
  included.
- **Runs:** with no run open, the detail pane offers **Open the latest run**.

### Changed

- **One layout on every page.** The page title and the page body share one
  column: it fills the window up to 1,360 px and is centred beyond that. Cards,
  panels, lists, tables and charts use the column's full width; only running
  text keeps a readable line length. Before, some pages stopped at 760, 980 or
  1,100 px and others filled the window.
- **Environment:** the two permission levels sit side by side, and Claude Code
  and Codex abilities do too on wide windows. Setup check rows use the width.
- **Usage & costs:** the daily chart is drawn at the panel's width (labels keep
  their size), and the figures use the same tiles as Home.
- **Inbox:** entries say how long ago they arrived (the exact time is in the
  tooltip), their buttons no longer wrap, and cards stack on narrower windows
  instead of squeezing the message.
- **Automations:** the background-mode card spans the page.

### Fixed

- **Website:** the two screenshots above the templates are the same size, line
  up at the top and keep a gap before the template cards (they used the
  text-and-image layout, so one was larger and touched the cards). The Home
  screenshot shows the new dashboard.
- **Browser demo (`pnpm dev`):** the Inbox keeps entries and their read state
  (newest 500, as in the app) instead of always being empty.

## [0.4.0] - 2026-11-26

Orchevia now runs more than coding work: content, research, media and data
workflows use the same agents, reviews and approvals, and every run shows the
files it made.

### Added

- **Home.** Orchevia opens on a page where you describe what you want done:
  **Draft a workflow** hands it to your own AI CLI through the generator, which
  drafts a graph you review before anything runs. Example goals fill the box in
  one click. Below: **Needs you** (runs waiting for an approval, runs that
  failed today), the setup steps left (connect an agent, a first run, an
  automation), **Start from a kind of work**, recent runs with this week's
  success rate, and your workflows with **Run** buttons.
- **Command palette.** Ctrl/⌘ + K, or **Search** at the top of the sidebar,
  finds a view, opens or runs a workflow, finds a template, opens a recent run,
  and drafts a workflow from a longer query. Arrow keys and Enter work as
  expected; it never opens over another dialog.
- **Files on every run.** Runs lists what a run's steps created or changed in
  the folders they ran in, newest first, with thumbnails for images. A preview
  shows Markdown, text, images, audio, video and PDFs; **Open** hands documents
  and media to their default app (never scripts, programs or web pages), **Show in
  folder** reveals the file and **Copy path** copies it. Hidden files and
  dependency, build and cache folders are never listed, and nothing outside the
  run's folders can be read.
- **Workspace folders.** A Command or Agent step with no folder of its own, in
  a workflow without a project folder, now runs in that workflow's own folder,
  `~/Documents/Orchevia/<Workflow name> (<id>)` (created on the first run; dry
  runs create nothing), instead of wherever the app happened to start. The short
  id keeps two workflows with the same name apart, the folder is recorded when
  a run starts (changing the root later never moves a waiting run), a workflow
  that works there takes one open run at a time (schedules and watchers wait
  for it, and a recovery waits too), and a folder that cannot be
  created fails the step with its path. A workflow that relied on the folder
  the app was launched from (a relative `bash scripts/check.sh`) now needs its
  **Project folder** set. Environment →
  **Workspace** chooses another root. The workflow panel and the step folder
  fields show the folder in use.
- **Eight templates beyond code**, each replayed end to end in the engine:
  **Blog Post from a Brief** (outline, draft, an editor's fact-check with up to
  two revision rounds, your approval, social posts), **Product Launch Kit**
  (positioning, then landing copy, email, social posts and ad variants in
  parallel, then a consistency check), **Research Report with Sources** (a cited
  report, then a second agent opens every source), **Translate a Document**,
  **Images from a Brief** (prompts you approve, then Codex's built-in image tool
  on a ChatGPT plan with no API key, or SVG illustrations from other agents),
  **Social Video Cuts** (9:16, 1:1 and 16:9 cuts and a thumbnail with FFmpeg in
  parallel, then captions), **Spreadsheet Insights** (figures and charts, with
  the numbers rechecked) and **Meeting Notes to Actions**.
- **Inputs that explain themselves.** A workflow input can carry help text, be
  marked as long text, or list its choices. The start form shows a choice list,
  a text area or the help under the field, a value naming a choice is stored as
  that choice (without stray spaces), and a run with a value outside an input's
  choices is refused. Edit them under **Details** beside each input in
  the workflow panel; the generator and the Simple JSON editor carry them too.
- **Wait for CI, run GitHub Actions, and work from GitHub issues.** Three new
  kinds of GitHub step:
  - **waitChecks** waits until CI finishes, on a pull request or on the commit
    you just pushed (check runs and commit statuses). It counts Actions runs
    that are still queued, waits for GitHub to show a just-pushed commit on the
    pull request (and fails rather than passing on the old commit's checks),
    and finishes only when two looks in a row find everything done; a commit
    GitHub does not have is refused with "push it first", while one pushed
    only with a tag counts. A failed check
    fails the step, with the end of each failed job's log as its output for a
    step that fixes it, so a workflow can push, wait, fix and push again in a
    bounded loop.
  - **runWorkflow** starts a GitHub Actions workflow (a build, a mobile app
    build, a release or store upload), waits for it and can download its
    artifacts into a folder of the repository, within the step's time. A
    passed run whose download fails fails the step and keeps the run's report.
  - **issueDetails**, **listIssues** and **commentIssue** work with GitHub
    issues; an issue fills `{{ticket.key}}`, `{{ticket.title}}` and the other
    ticket variables, as a Jira ticket does.

  The generator knows all of them, and n8n export turns them into `gh` commands.

- **Shortcut tickets.** A Ticket step now reads a Shortcut story as well as a
  Jira issue, using whichever tool its server lists (`stories-get-by-id` or
  `jira_get_issue`). Give it the story number, `sc-123` or the story's link; the
  story fills `{{ticket.key}}` (`sc-123`), `{{ticket.title}}`,
  `{{ticket.status}}` (its workflow state), `{{ticket.url}}` and the other
  ticket variables, its tasks become the acceptance criteria (finished ones
  marked done), and **Check server** accepts either tool for a Ticket step. A
  server that cannot list its tools is read as a Jira server, as before. A new **Shortcut** setup
  connects Shortcut's hosted server with browser sign-in.
- **Six more MCP setups (28 in all):** Shortcut under **Code & tickets**, and
  under a new **Apps & releases** group Firebase (official), Netlify (official),
  Lovable (official), Mobile devices (drive iOS simulators and Android emulators
  to test an app) and Maestro (UI test flows).
- **Release and deploy commands count as publishing:** `gh workflow run`,
  `gh release upload`, `fastlane supply`, `fastlane pilot`, `fastlane deliver`
  and the `upload_to_*` actions, `eas submit` (or `eas-cli submit`),
  `firebase deploy`, `netlify deploy`, `vercel deploy` and `vercel … --prod`, so
  feedback is handled before them and an unmarked one is flagged.
- **Media and document tools.** Environment → Local tools detects FFmpeg,
  ImageMagick, Pandoc and Python under **Media and documents**, with what each
  is for and how to install it. Template cards say what they need: ✓ FFmpeg when
  it is installed, ✕ FFmpeg when it is not, web search, an MCP server or a Git
  repository.

### Changed

- **Templates** has a search box and kind filters (Software, Content &
  marketing, Research, Media & design, Data & operations, Getting started),
  groups built-ins by kind, and content, research, media and data templates no
  longer borrow a code repository: their project folder is optional and blank
  uses the workflow's workspace folder.
- **The start form asks for inputs first** and folds the limit overrides away;
  the Expand toggle for long values sits beside the field label.
- **The generator designs work beyond code:** deliverables as named files,
  drafting and reviewing in separate steps with a review loop and an approval
  before publishing, media processing in Command steps with inputs passed as
  arguments, and inputs with help text, long text and choices.
- The workflow panel calls `defaults.repoDir` the **Project folder**: a
  repository for code work or any folder for documents and media.
- **README and website.** The site's What's new covers 0.4 (CI and Actions
  steps, Home, Files, the new templates, Shortcut tickets, workspace folders),
  its setups list has all six groups including **Apps & releases**, its
  template list shows all 21 with "New" only on 0.4 ones, and the Templates and
  MCP setup screenshots show 0.4. `pnpm version:check` now also
  checks the version in the site's structured data, which had stayed at 0.3.2.
- Dependencies refreshed within their ranges.

### Fixed

- **Codex steps outside a Git repository** no longer stop at Codex's own
  repository check: a step whose folder is outside any repository, and drafting
  a workflow without a repository, run with `--skip-git-repo-check` (once, even
  when a profile already passes it). Repository folders keep the check.
- **Review loops in the browser preview** (`pnpm dev`) ended at their loop
  limit because the mock read the severity scale in the echoed prompt as a
  finding; a mock review now reports nothing, as a clean real review would.

## [0.3.3] - 2026-11-25

### Added

- **Agents keep what you already have.** Workflow steps run your own Claude Code
  and Codex, which already load your MCP servers, claude.ai connectors (Jira,
  Slack, Gmail…), skills and personal instructions. **Environment → Agents →
  Abilities from your own setup** (also a new **Abilities** step in the setup
  wizard) lists them with **Find what my agents can use**, which runs only
  `claude mcp list`, `codex mcp list` and `codex plugin list` and sends no
  prompt; servers are shown by program and address only, never their arguments.
  For Claude Code it shows each connector's status and whether a step may use
  it: allowed by full access, by your own Claude Code settings, or allowed here
  with one switch (**Allow all** for the rest). Web search and fetch get the
  same switch, and anything allowed that the list does not show (not found yet,
  renamed or removed) stays listed with **Remove**. Allowed connectors reach
  profiles whose permissions follow the app default; a profile that gets its
  own allow-list through **Add to allowed tools** keeps them in that list.
  Codex shows its MCP servers, plugins and `AGENTS.md`; it has no allow-list,
  so its own approval settings or full access decide.
- **Use your browser in workflow steps.** Claude Code runs headless without
  Claude in Chrome unless asked, so steps could not use the browser you had set
  up. Turn on **Your browser (Claude in Chrome)** once in Environment or the
  wizard, or per profile in Agents (**Browser**: app default, on or off): those
  steps run with `--chrome`, and below full access the browser's tools are
  allowed without asking. A profile set to **Off** runs with `--no-chrome`;
  following an app that leaves the browser off adds no flag, so your Claude Code
  settings decide. Turning it on confirms first and names the enabled schedules
  and watchers that will use it unattended, and a workflow whose steps use the
  browser lists **Use your browser and its signed-in sites** among its
  automation risks.
- **Renamed connectors are named.** After a successful Find, a warning lists
  the MCP servers your workflows' Agent steps still require (`requiredTools`)
  that Claude Code does not list, with the connector each became when only the
  copy number changed (reconnecting "Atlassian Rovo (2)" can make it "Atlassian
  Rovo").

### Changed

- **Environment is grouped and in a clearer order:** a jump bar, then
  **Agents** (permissions, abilities, setup check), **MCP servers**, **Local
  tools** (the GitHub CLI card shows whether `gh` is signed in, the Git card
  what Git steps do), **Updates** and **Diagnostics**. **+ New MCP server**
  sits at the top of the page, and the jump links move keyboard focus to their
  section.
- **List tools and a server check can be hidden again:** the button becomes
  **Hide tools** or **Hide check**; the tool list has its own **Refresh**, the
  check **Check again**.
- **The new MCP server list leaves out setups you already connected**, naming
  them below the list (with the name you saved them under) and offering **Add
  another one**. Saved servers show which setup they came from.
- Required-tool notices, refused-run suggestions and the inspector count the
  abilities allowed in Environment as granted.

### Fixed

- **A server saved from an older setup looked unrelated to it.** A Jira server
  saved with v0.3.0 is called "Jira" and runs `uvx mcp-atlassian`, while the
  setup is now "Jira & Confluence" with `--read-only`, and the new server list
  offered Jira again. The list now leaves it out, its card names the setup it
  came from, and **Review the update** opens the form with the current name
  and arguments; nothing changes until you save, and dismissing the offer keeps
  the server as it is. A server saved from the old Slack binary is recognized
  too.
- Dependencies refreshed within their ranges.

## [0.3.2] - 2026-11-25

### Changed

- **One layout on every screen.** Every view starts at the same left edge
  (Playbooks no longer sits in a centred column), section headings share one
  style, and a section's actions sit on their own row under its explanation:
  Environment's **+ New MCP server** and **MCP setup guide** no longer float at
  the far right of the window. Prose, single panels and empty states share one
  reading width, and empty states are left-aligned.
- **Toolbars read the same everywhere:** actions first, then links to other
  views (**Runs →**, **Usage & costs →**, **Templates →**, **Agents →**), then
  **Refresh**.
- **Usage & costs** uses the same section titles and segmented switch as the
  rest of the app and fits its seven totals on one row.
- The sidebar's **Auto / Dark / Light** switch shares its width evenly.

### Fixed

- **Run progress agrees with itself.** The run header counted every recorded
  row, Start and End included ("13 · 4 skipped"), while the progress bar counted
  working steps ("7 of 10 steps done · 3 skipped"). Both now count the same
  steps, and rejected approvals and cancelled steps are listed apart from
  failures. A skip that a correction round leaves in place stays counted, and a
  run from before workflow snapshots is counted by its recorded steps.
- **A finished run's bar is full.** Skipped steps were drawn in the grey of the
  empty track, so "100%" sat over a bar that looked a third empty. They are now
  a muted, hatched green.
- **"Detect current"** keeps one line beside the branch field in the inspector.
- **The same message no longer stacks.** Choosing a saved repository and then
  **Load playbook** showed "No saved project knowledge…" twice; a repeated
  message now updates the visible one in place, flashes once, is announced
  again and starts its time again, while a focused **Dismiss** keeps its focus.
  MCP server errors name their server.
- **apt upgrades reach new releases again.** The Pages deploy that rebuilds the
  apt repository after a release looked up its upload too early and failed
  (GitHub lists a fresh artifact seconds late), so `apt upgrade` stayed on
  0.3.0. The deploy now waits and retries, and re-running it works.
- **Project site:** the live demo's run log matches the height of the workflow
  beside it, and the apt commands wrap inside their card instead of running off
  the page.

## [0.3.1] - 2026-11-25

### Added

- **n8n import and export.** Workflows → **Import / Export** turns the open
  workflow into n8n workflow JSON (paste it onto an n8n canvas) or Orchevia
  Simple JSON, and imports either format as a new workflow. Templates import
  accepts n8n JSON and export offers it too. Inserted values stay one shell
  argument in n8n, n8n nodes without an equivalent become steps that stop the run
  until you replace them, and every conversion lists what changed.
- **22 MCP setups in the new server form**, each with sign-in steps, the
  variables to export with a presence check, and tools to call: Google
  Workspace (Gmail, Drive, Docs, Calendar and Sheets in one server), Microsoft
  365, Slack, Notion, Jira and Confluence, GitHub, GitLab, Linear, Sentry,
  Fetch, AWS Knowledge, Context7, Brave Search, Cloudflare Docs, Playwright,
  Supabase, PostgreSQL, Stripe, Filesystem, Git, Memory and Figma.
- **MCP templates:** Summarize a Web Page (Fetch), Answer from AWS Docs (AWS
  Knowledge) and Slack Channel Digest (Slack). They need no repository, and
  the Use dialog names the setup each one expects.
- **Detect commands** in Playbooks reads package.json, Cargo.toml, Makefile,
  justfile, go.mod, pyproject.toml, composer.json, deno.json, Gradle, Maven
  and mix.exs to suggest test, lint and build commands. Nothing runs.
- **More coding CLIs** in one click through the Custom CLI adapter: GitHub
  Copilot CLI, Cursor CLI, Qwen Code, Amp, Aider, Goose and Kiro CLI. Each
  supported CLI shows its install command or version and a Create profile
  button.
- A **JSON editor** with syntax colors, line numbers, Format (which keeps every
  number exactly as written), and the line and column of the first syntax error,
  in the workflow JSON, import, dry-run fixture and playbook dialogs. Read-only
  JSON is colored too.

### Changed

- **Playbooks** explains what a playbook is for, opens the saved playbook of the
  current repository, and uses one form with a single **Save playbook** button.
  Detection never overwrites saved values, and clearing a saved value asks first.
- A shared **switch** replaces button pairs for Simple and Advanced JSON,
  schedule cadence, the usage date range, command or script mode and the theme.
- **Run progress** is a full-width bar split into done, failed, skipped and
  active steps, with the percentage beside the counts.
- A refreshed interface: line icons in the sidebar, consistent buttons, fields,
  cards, pills, dialogs and scroll bars, a grouped workflow toolbar, template
  cards with tags and inputs, and run history rows that lead with the workflow.
- Agents lists your profiles first. Known models moved into a collapsible section.
- The Google Docs and Gmail recipes are replaced by the Google Workspace setup;
  servers you already saved keep working.

### Fixed

- Agent CLIs and commands now see a `PWD` that matches their working folder.
  OpenCode reads its project folder from `PWD`, so it ran in Orchevia's own
  folder instead of the step's repository.
- The Gemini setup hint explains that headless runs stop in untrusted folders.

## [0.3.0] - 2026-11-24

### Added

- **Review rounds** in Runs show fixed, still-open, new and reintroduced
  findings, with severity changes and links to the visits that reported them.
  P0/P1 notifications include a round summary when available. [Issue #55](https://github.com/iazaran/orchevia/issues/55)
- Agent profiles and setup checks for **Muse Code**, **Google Antigravity CLI**,
  **Gemini CLI**, and **OpenCode**, alongside Claude Code, Codex and custom CLIs.
- Environment recipes for **Slack**, **AWS Knowledge**, **Google Docs**, **Gmail**
  and **Jira** prefill the local server editor and guide you through setup.
- The **First Workflow** template introduces commands, Runs and human approvals
  without a repository or an AI agent.

### Changed

- **Playbooks** opens saved repositories directly so you can reuse commands,
  conventions and reviewer choices. Suggestions, preferences, exports and
  generation history are still available from Playbooks.
- The run history and selected run details scroll independently.
- Setup recommends profiles for detected CLIs. Review templates use role labels
  and Ticket to Draft PR asks the fixer to verify current findings before editing.
- The README and website lead with installation and the first workflow.

## [0.2.0] - 2026-11-11

### Added

- **Send feedback to a step while its run is going.** While a run is running or
  paused, **Feedback** on a step lets you write something like "Keep compatibility
  with the old configuration." The step that is running finishes first; before the
  run publishes anything (its first push, pull request or comment step), reaches an
  approval or finishes, the AI step the feedback concerns checks it against its work.
  - If the work already does it, the explanation is recorded and nothing reruns.
  - If it needs a change, that step runs again with your feedback, and every step that
    uses its work (tests, reviews, the push) runs again after it. Parallel work it does
    not touch is kept, and the original results stay in the history next to the
    corrected ones.
  - No extra approval is added: the run continues by itself. An approval you placed
    after the corrected work is asked again, because the work changed.
  - Each step lists its feedback as waiting, being checked, already satisfied, being
    addressed, addressed, needs your attention, arrived after publishing or not
    processed, with links to the check and the correction.
  - Feedback that arrives after publishing started is recorded but not applied: what
    was pushed or posted cannot be recalled. A recovered run that reuses a publishing
    step's result counts as published from the start.
  - A run makes at most two correction rounds by default (1–5 in **Usage limits**).
    Past that, or when a check cannot decide, a correction fails while the run carries
    on, or no AI step can act on the feedback, the run pauses before publishing;
    **Review feedback pause** lets you continue as it is or cancel. A correction that
    fails with nowhere to go fails the run like any step; recovery carries its
    feedback over. Checks and corrections count as agent attempts and spend.
  - Feedback survives pauses and approvals. If Orchevia is closed mid-run, the run
    fails as before, its feedback reads not processed, and **Recover failed run**
    carries it into the new run.
- **Steps that publish say so.** GitHub pull requests and comments publish; any other
  step can be marked with **Publishes** in the step inspector. The built-in templates
  mark their push step, generated drafts mark commands that push or publish, and a
  command that plainly pushes without the mark gets a warning. Feedback is only
  guaranteed to come before marked steps.
- **Check server** in Environment checks an MCP server when you click it: the program
  is found, it starts and answers, it lists its tools, and the tools your workflows
  use on it are there. It never calls a tool, stops a silent server after 45 seconds,
  can be cancelled, and says what to do when something fails.

### Changed

- **Runs read as what happened.** Each step card now leads with what the step is for,
  what it is doing right now ("Editing src/login.ts", "Running cargo test") and what
  it achieved: files changed, tests passed or failed (from exit codes and the test
  runner's own summary), commands that failed, its task list, review findings,
  timeouts and refused tools. Text the agent wrote about itself is labelled as its
  words. Commands, logs, agent activity and CLI usage move under **Details and log**,
  open by default when a step failed. Labels tell attempts, loop visits, reused
  results, simulations, corrections and feedback checks apart, and the run header
  shows progress and which steps are running now, including parallel ones.

### Fixed

- **Dry-run fixtures cannot fake** a step's digest, a correction or a feedback check.

### Added

- **Check setup proves an agent profile works.** It replaces the profile **Test**
  button, which only ran `--version`. The check sends one short prompt in a
  temporary folder and shows, item by item, whether the CLI is installed, signed
  in and answering, reads a file in its working folder and, at the profile's
  permission level, edits one without asking. A signed-out CLI, a usage limit, a timeout and refused tools each
  name their fix. Run it per profile in **Agents**, or for every profile in
  **Environment → Agent setup check** and at the end of the setup wizard. It runs
  only when you click it and uses your plan like any other prompt.
- **AppImage and macOS copies update in place.** When a newer release is ready,
  **Environment → Updates → Install and restart** downloads the signed update,
  checks its signature against the key built into the app, replaces this copy and
  restarts. It waits for running workflows to finish. Debian and Ubuntu keep
  updating through apt. Copies older than 0.1.24 update by hand once more.
- **Command steps can run a script file.** Choose **Script file** in the step
  inspector, then browse or type a path (relative to the step's working folder or
  the workflow's repository; `~/` works), what runs it (bash by default) and its
  arguments. The script lives in your repository, where it can be read, reviewed
  and tested, instead of a long `bash -c` line inside the workflow. Switching
  between Command and Script file keeps what you typed, and a missing or
  unreadable script fails its step naming the full path it looked for.
- **Runs show the exact command each Command step ran** ("Would run" in dry runs),
  and **Save this command to the project playbook** saves that command.
- **A weekly canary checks the newest Claude Code and Codex** against every
  command line Orchevia sends them, built by Orchevia's own code and read by its
  own output decoder, so a CLI update that renames, drops or ignores a flag is
  caught before it reaches you. It runs signed out, with no secrets.
- **Linux packages are launched before a release ships them:** the app from the
  `.deb` and the AppImage must start on a clean system and open its database, as
  the macOS DMG already did.
- **Process-tree cleanup is tested on macOS too:** cancel, timeout, MCP server
  shutdown and quitting stop the CLI's whole process tree, checked in the macOS CI
  job.
- **Every view and dialog is checked with axe-core**, including keyboard focus in
  dialogs.
- **`docs/smoke-tests.md`** keeps the desktop smoke-test matrix: what each
  installer checks automatically and the manual steps for the rest.

### Changed

- **Save as template** lists the setup **Use template** will ask for (a
  repository, an MCP server) and, separately, the problems it refuses until they
  are fixed. Saving stays allowed.
- **Saving a command to the project playbook** is offered only on steps whose
  label names test, lint or build, with that field preselected. Setup steps such
  as worktree creation are no longer offered as the project's test command.

### Fixed

- **Nested loops run as drawn** (for example a fix loop inside a review loop).
  - An outer loop that restarts at a step before the inner loop no longer fails
    with "Scheduler deadlock" once the inner loop goes round.
  - Steps after a loop wait for its last pass, including a join another branch
    also feeds. Before, a fix inside the inner loop, or a failing test routed into
    the fix, could start them early, and the run still ended **Succeeded**.
  - Exits and failure routes are no longer marked "skipped" while their loop can
    still go round, so run history stops showing skips for steps that run later.

  Visit limits (`maxVisits`) count the whole run, so an inner step's limit must
  cover its rounds on every outer pass; **Nested loops** in `docs/execution.md`
  explains this.

- **The editor's instant checks report what a run would.** The checks shown while
  you edit, the browser preview and the Templates setup list now report the same
  problems, with the same wording, as the checks that run when you start a
  workflow: loops, edge labels, unreachable steps, unknown variables, Git and
  GitHub fields and input names. One shared set of test workflows keeps the two
  in step.
- **Escaped `\{{…}}` text** in prompts is no longer reported as an unknown
  variable, and a step on two loops is reported once.
- **The browser preview replays loops like the app.** Several loop runs there
  ended "succeeded" without running the steps after the loop, and a stuck run
  now fails with "Scheduler deadlock" as the app does.
- **A signed-out Claude Code step says why it failed.** It showed "CLI reported a
  failed result."; it now shows Claude Code's own words, such as "Not logged in ·
  Please run /login".
- **Screen readers:**
  - Git, GitHub and MCP step fields read their real labels, not just the
    placeholder, and the memory export box has a name.
  - Each run step's output area and its **Show full output** / **Collapse**
    buttons name their step, instead of many identical "stdout output" regions.
  - The open run, the open workflow and the chosen schedule cadence are announced
    as selected, not shown by colour alone, and the Inbox button reads its unread
    count ("Inbox, 2 unread").
  - Creating an agent profile opens "New profile" rather than "Edit profile", and
    heading levels no longer skip from h1 to h3.

## [0.1.23] - 2026-10-24

### Fixed

- **The Runs page no longer scrolls past its last step.** A long run's page kept
  scrolling into blank space below the End step and pulled the sidebar up with
  it: the hidden "Step N:" label on each timeline row (added in 0.1.22) was
  placed against the window instead of its view. The window itself no longer
  scrolls, and jumping to a step from the timeline stays inside the page.
- **Loops route the way they read.** Three single-loop cases ended a run as
  **Succeeded** without doing everything:
  - a first pass that failed into its fix step skipped the steps after the loop;
  - a failure on a later pass was dropped when its failure route had been
    skipped on an earlier pass;
  - a step's second pass counted as the arrival of another branch at a join
    after the loop, which then started early and read that branch's partial
    output.

  A step that fails when its only failure route already ran now fails the run, and
  resuming a paused run replays its history in the order steps finished.

- **Steps that finished keep their result.** A Git or GitHub step that was
  already running when a parallel step failed, or the run was cancelled, was
  recorded as cancelled though the commit or PR existed (and recovery offered to
  repeat it). Ticket and MCP steps record cancelled only when the stop interrupted
  the call, and a step that fails after you cancel leaves the run cancelled.
- **Retries and timeouts.** A run paused at its agent-attempt budget between
  retries started the retries over when continued (a policy of three ran four).
  A command that filled its error output before timing out lost the "timed out
  after Ns" reason.
- **Recovery** finds a reused result for a step on a branch inside a loop that an
  earlier pass skipped, instead of failing with "No reusable result for this
  visit".
- **The run page:**
  - A run waiting for approval reads "so far" in the run list, not "took 12m"
    ticking up.
  - An approval's prompt is shown as a prompt, not a red error; once decided, the
    waiting row reads "waited" next to the decision.
  - Runs a schedule or watcher starts appear while the page sits idle.
  - The approval note, "Copied" and the playbook field choice stay with their own
    run; approving no longer jumps back to that run when it finishes.
  - A run of a deleted workflow keeps the workflow's name; the usage guard row is
    named, and rejected, skipped and retrying steps have their own timeline colour.
- **Typing in list and folder fields.** Arguments (Command steps, agent profiles,
  MCP servers), Git stage paths and MCP key=value lines dropped Enter, so a second
  line could not be started and lines merged; folder fields dropped a space typed
  at the end of a word.
- **The workflow editor:**
  - Drawing the loop-back of a hand-built review loop no longer deletes the line
    into the first review.
  - Deleting a step removes it from other steps' context and input references,
    and deleting a step together with an edge no longer brings the edge back.
  - The only Start or End can no longer be deleted (the toolbar cannot add them).
  - Renaming a workflow input keeps focus, and a new input never repeats a name.
  - Number fields accept only whole numbers, instead of saving values the app
    could not read ("Save failed: invalid args").
  - A condition's text form keeps backslashes and values such as "or".
  - Git branch and checkout steps and a PR's head branch may be left blank when
    the workflow has a default branch, as their fields say.
- **Workflow assistance.** Arrange and Optimize accept workflows with unfinished
  steps, and those steps alone no longer block accepting the result. Optimize keeps
  each Agent step's required tools and, when a proposal leaves out its edges, the
  saved connections. Accepted and discarded generations are recorded as such.
- **Dialogs.** A confirmation asked for from inside a dialog opens above it
  instead of behind it; selecting text and letting go outside an editor no longer
  closes it; focus returns to the button that opened a confirmation.
- **Schedules** refuse fractional hours, minutes and intervals with a clear message,
  "Preview next runs" clears when the timezone changes, and a huge cron step no
  longer wraps around to every minute.
- **Git and GitHub.** Relative and `~/` worktree paths resolve inside the
  repository and the home folder, as git does. A new PR is read back by the URL gh
  prints, so one opened from a fork head (`owner:branch`) no longer fails. The GitHub status names the account for older
  `gh` versions too, and never as "null".
- **The window stays responsive** while gh, branch detection, Usage & costs and the
  diagnostics bundle work; they no longer run on the window's main thread.
- **Development:** the browser mock (`pnpm dev`) keeps schedules, watchers,
  notification choices and custom models across reloads and checks MCP servers and
  custom models as the desktop app does.

### Changed

- Dependencies refreshed within their declared ranges.

## [0.1.22] - 2026-10-23

### Changed

- **Validation waits until you ask for something.** Schedule, watcher, agent
  profile and MCP server editors no longer open with a red error about fields you
  have not reached: Save stays clickable, and the first Save names what is missing
  next to the button. The workflow editor no longer pops up validation messages
  while you build. A quiet count in the canvas toolbar ("2 to finish") opens the
  list, and each entry selects its step; the selected step's inspector shows what
  it still needs, and pressing Run lists the unfinished steps with **Show step**.
  A condition typed in text form shows its parse error under the field once you
  leave it, instead of on every keystroke.
- **Usage & costs shows what the work cost on your plans.** Enter what you pay
  each month for Claude Code and Codex (or choose pay per use) under **Your plans**.
  **Estimated cost** spreads each monthly fee over the days its CLI ran agents in
  Orchevia, split by agent time when a workflow or model filter is on,
  with an optional share for use outside Orchevia. The CLI's dollar figure is now
  called **API value** (what pay-as-you-go pricing would charge) and, when every
  figure is known, shows how many times your plan cost it is worth. **Cost by provider** and the daily table add
  the estimate; each finished run's header shows its own **Cost on your plans**.
  The billing-period fee lists and manual allocation are replaced; enter your plans
  again if you had used them.
- **The run page is easier to read.** It opens with the run's facts (start,
  duration, steps with skipped and failed counts, agent attempts, cost, API value),
  then a **Report** from the workflow's final step (a Summary step rather than the
  last agent check), with `Key: value` lines as a two-column list. A failed run's
  report names the step it stopped at, or the approval that was rejected. Every step is a numbered card with its
  status colour down the left edge and its own controls inside it; the timeline
  uses the same numbers. Saving a command to the project playbook now sits folded
  inside its step as **Save this command to the project playbook…**.
- Dependencies refreshed within their declared ranges.

## [0.1.21] - 2026-10-23

### Fixed

- **macOS: "Orchevia.app is damaged and can't be opened."** The DMGs held an app
  whose only signature was the one the linker adds to the executable, with nothing
  over the bundle. On Apple Silicon, macOS reports a downloaded copy of such an app
  as damaged and offers only the Trash. The app is now signed as a whole bundle
  (ad-hoc; it is still not notarized), so the first launch asks for **Open Anyway**
  in System Settings → Privacy & Security instead (System Preferences → Security &
  Privacy on macOS 12 and earlier). A copy of v0.1.20 or earlier
  opens after `xattr -dr com.apple.quarantine /Applications/Orchevia.app`.
- Backport the upstream glib string-iterator safety fix (RUSTSEC-2024-0429) to
  the GTK-compatible 0.18.5 dependency, with an optimized Linux regression test.

### Changed

- The macOS first-launch steps in the README, the website, the release notes and
  **Environment → Updates** describe **Open Anyway**. macOS 15 dropped the old
  right-click → Open shortcut.
- Re-enable monthly grouped npm and Cargo patch PRs from Dependabot while
  retaining compatible version ranges and independent security updates.
- Dependencies refreshed within their declared ranges.

### Added

- **macOS release checks.** Before anything is published, the release refuses a
  macOS app that is not signed as a whole bundle, checks that the DMG holds the
  same signed app, and launches the DMG's copy until it opens its database (the
  Intel build under Rosetta). Pull requests that change packaging run the same
  build and checks on an Apple Silicon runner (**Desktop macOS**).
- **apt repository.** Debian and Ubuntu users can add the signed repository at
  `https://iazaran.github.io/orchevia/apt` and get new versions with
  `sudo apt upgrade` (see the README). It holds the newest three releases and is
  rebuilt by the Pages workflow after each release.
- When Orchevia was installed from the apt repository, **Environment → Updates**
  suggests `sudo apt update && sudo apt upgrade` instead of a download.

### Removed

- The early planning drafts under `docs/superpowers/`. The same designs are
  recorded in `implementation-plan/`, and the project website no longer serves
  them.

## [0.1.20] - 2026-10-22

### Added

- **Pause and resume from the card.** Schedules and watchers have an on/off switch
  on their card, so pausing no longer needs the editor. The same shared switch now
  drives Background mode, desktop notifications and update checks.
- **Update notices.** Orchevia asks GitHub for its latest release shortly after
  launch and twice a day. A newer version shows a banner, one Inbox entry and, with
  desktop notifications on, one desktop notification. **Environment → Updates**
  shows your version, links the installer that matches your install (.deb,
  AppImage or DMG) with the steps to apply it, and turns automatic checks off.
  Nothing installs automatically.
- **Quit Orchevia** on the Background mode card, for desktops without a tray icon.
- Schedule cards show the last run time, the last result (started, deferred,
  skipped, blocked) and a hint when a run is due or waiting for a free slot.

### Changed

- The scheduler sleeps until the next slot or watcher poll is due and checks at
  least once a minute; saving a schedule or watcher wakes it at once.
- Interval schedules sit on a grid aligned to midnight in their timezone (standard
  time for `local`), so hourly runs on the hour in half-hour zones too. Intervals
  stay exactly N seconds apart across daylight-saving changes; use a Daily schedule
  for a fixed wall-clock time.
- Cron with both a day of month and a day of week restricted runs on either one
  (standard cron). Leap-day expressions are found up to five years ahead.
- Development: `pnpm tauri dev` while an installed Orchevia runs only focuses the
  installed app, because they share an identifier; quit it first.
- Dependencies refreshed within their declared ranges.

### Removed

- The **Scheduler checks every** setting (30–3600 s). Slots no longer depend on it.

### Fixed

- **Schedules run on time while Orchevia is open.** A slot ran only if the scheduler
  noticed it within 5 minutes, but it could check as rarely as once an hour, so most
  slots were skipped without a trace. Every slot that comes due while the app runs
  now starts, however late the check. The missed-run policy covers only time the app
  was closed or the computer slept, and a skipped slot says so on its card.
- **Editing a schedule recomputes its next run.** Changing the cadence or timezone
  kept the next run of the old timing: an hourly schedule changed to every 5 minutes
  still waited for the next hour. Pausing clears the next run, resuming computes a
  fresh one, and renaming keeps a pending one. A stale editor copy no longer
  overwrites the last run or result.
- **Only one Orchevia runs.** Opening the app while it was hidden in background mode
  started another copy with its own scheduler on the same database, and that copy
  marked the first one's active runs as failed. Opening it again now shows the
  running window; on macOS the Dock icon does too.
- **Background mode without a tray icon.** GNOME shows no tray icons unless the
  AppIndicator extension is installed, so a hidden Orchevia could neither be shown
  nor quit. The Background mode card now says so and offers Quit, and the first
  hide sends a desktop notification explaining how to get back.
- **Held-back runs keep their place.** A slot deferred by the two-run limit or an
  active run of the same workflow was later dropped as "missed" (one-time schedules
  were retired). It now runs as soon as a slot frees while Orchevia keeps running;
  after a quit or sleep the missed-run policy decides. **Run now** counts as that
  slot's run.
- **Blocked schedules notify once.** A schedule whose workflow now needs trust, was
  deleted or failed to start notified on every check. It now skips that slot and
  reports each change once; watcher errors also notify once per new error.
- Scheduler and watcher desktop notifications ignored the desktop-notification
  switch. They now follow it and the **Failures** preference.
- `local` daily, weekly and cron schedules were an hour off after a daylight-saving
  change. Every slot now follows the system zone's rules: a time skipped by the
  spring-forward jump runs an hour later, and a time repeated by the fall-back hour
  runs once (a cron with `*` in the hour field keeps running through it).
- Cron expressions that can never match (31 February) are rejected instead of
  silently never running.
- The one-time date field showed and saved UTC as if it were local time, moving the
  run by your UTC offset. **Run now** before a one-time schedule's time no longer
  uses it up, and a finished one shows **Done** instead of a switch that turned
  itself back off.
- The desktop-notification checkbox always showed off after reopening Automations.
- A save racing a scheduler check could lose the run record or put back a slot that
  just ran, starting it twice, and **Run now** could overwrite a concurrent check.
  Saves now write only if the stored schedule did not change meanwhile.
- Schedules and watchers saved by older versions (for example with `every_secs`)
  could never record a check, so a due slot could start again on every check.
- The browser mock (`pnpm dev`) validates schedules with the desktop app's rules and
  messages.

## [0.1.19] - 2026-10-21

### Changed

- **Agent permissions are decided once.** Headless Claude Code and Codex cannot
  ask for permission mid-run, and since v0.1.16 every refused tool fails the step,
  so workflows stopped at a different refused tool on each run and asked for new
  rules every time. Now one app-wide choice covers every Agent Profile:
  - **Let agents work without asking** gives Claude Code
    `--permission-mode bypassPermissions` and Codex
    `--dangerously-bypass-approvals-and-sandbox`, so no step is refused a tool.
  - **Follow each CLI's own settings** keeps the previous behaviour.

  Choose it in the setup wizard's new **Permissions** step or in **Environment →
  Agent permissions**. Until you choose, nothing widens: starting a run, using a
  template or importing one asks once, and can switch profiles that collected
  their own allow-lists back to the app default.

- Agent Profiles get an **App default** level, the new default for every
  profile without an explicit level. Agents shows what each profile runs with,
  and a profile can still keep its own level (CLI settings, Allowed tools or
  Full access). Profiles whose extra arguments set permissions themselves keep
  them.
- Refused steps in Runs offer **Let agents work without asking** next to adding
  the suggested rules, and the refusal message names it.

### Fixed

- Suggested rules for a refused shell command no longer treat a heredoc body or a
  redirection as commands. A refused `cat > PR_BODY.md <<'EOF' … EOF` suggested
  rules such as `Bash(The *)` and `Bash(EOF *)`, which admit nothing.

### Security

- Full access chosen app-wide counts as **Run AI CLI with full access** in
  workflow risks and schedule trust checks, exactly like a Full access profile.
  It never enables a schedule or watcher by itself.

### Dependencies

- Refreshed npm and Cargo dependencies within their declared ranges (Tauri
  2.12.5, Tauri CLI 2.12.4, Vite 8.3.5).

## [0.1.18] - 2026-10-21

### Fixed

- The built-in templates now run as shipped for a new user:
  - **Implement a Task** (was Implement Ticket) asks for the task as a
    description or pasted ticket text and never fetches links, which default
    Claude Code permissions refuse. Before, its first step always failed with
    missing `ticket.key` and `ticket.title`.
  - **Ticket to Draft PR** sends fix rounds back to both reviewers, runs the
    tests, commits, pushes the branch and then opens the draft PR. Before, a
    Codex finding looped until "Loop limit exceeded", and nothing pushed the
    branch.
  - **Review Pull Request** asks for the PR number, reviews the PR's diff, and
    asks for approval before posting one comment with both reviews.
  - **Address Review Feedback** (was Watch Review Feedback) checks out the PR,
    loads its feedback and routes on P0 as well as P1 findings.
  - **Investigate Bug**, **Refactor**, **Dependency Upgrade**, **Run Multi-Agent
    Review** and **Create Draft PR** ask for what they work on (the bug, the
    refactor goal, the install command, the base branch, the PR title) and push
    before opening a PR. Pushes fail fast instead of waiting for a credential
    prompt, and Create Draft PR's checkout is not blocked by untracked files.
  - Every implementation step declares the tools it needs (`Edit`, `Write`) and
    is told not to run tests, builds or package managers (the workflow does), so
    a missing Claude Code permission shows up when the template is used, not as
    a refused step mid-run.
- A clean review no longer reads as a blocking one. `node.<id>.severity` now
  comes from finding blocks first; a plain-text `P0`–`P3` tag no longer counts
  when it names the scale (`P0–P3`) or is negated right before it ("No P0/P1
  issues found"), while "Found P0/P1 issues" still reports P0. A review without
  findings reads as an empty severity instead of failing the condition with an
  unknown variable, and a later clean visit replaces an earlier finding.
- A loop whose fix step returns to the reviews through another step
  (`gate -true-> fix -> tests -> … -> gate`) no longer skips the exit path on the
  first round. Before, such a run could end as succeeded without ever running the
  steps after the loop. If the loop ends another way (a failure route), the
  waiting exit is skipped instead of stalling the run, and a fix branch that has
  used its visits ends the run with "Loop limit exceeded" instead of a scheduler
  deadlock. The browser demo follows the same rules.
- AI steps without their own working directory run in the workflow's repository
  directory, like Command, Git and GitHub steps. Before, they ran in Orchevia's
  own folder.
- The GitHub "Changed files" step uses `gh pr view --json files`; it called a
  `gh pr diff --numstat` option that does not exist.
- Ticket steps accept a Jira URL as well as an issue key.
- The "Review loop" sample re-runs both reviewers after a fix, and the "Review
  pull request" sample asks for approval before posting.

### Added

- **Use template** opens a short setup: the repository folder (required), the
  Jira/MCP server for ticket steps, the inputs each run asks for, and any tool
  permissions the mapped profiles lack.
- The core tests replay all nine built-in templates end to end in the real engine
  with stub Claude/Codex CLIs, a fake Jira server, a fake `gh` and a local Git
  remote.

### Changed

- Dependencies are refreshed in each release PR with the new `pnpm deps:update`
  (npm and Cargo within their declared ranges, then a version check and a list of
  what was held back). Dependabot now opens version-update PRs only for GitHub
  Actions; security updates are unaffected.
- `pnpm version:check` fails when a Tauri npm package and its Rust crate differ in
  major.minor (`@tauri-apps/api` and `tauri`, `@tauri-apps/plugin-*` and
  `tauri-plugin-*`), which Tauri refuses to build.
- Dependencies were updated within their ranges: eslint 10.13.0,
  typescript-eslint 8.72.0, tauri 2.12.4, tauri-build 2.7.3, tokio 1.54.0, and
  current patch releases of their dependencies.

## [0.1.17] - 2026-10-20

### Added

- The project page was rebuilt for the public launch:
  - an interactive, in-browser replay of a ticket → reviewed draft PR run that
    pauses for your approval, reviews in parallel, loops once for a fix and opens
    a draft PR;
  - a step-by-step guide to the workflow generator;
  - a tabbed tour of real app screens (editor, runs, usage, agents);
  - download cards that recommend the installers for the visitor's OS, and a
    link-preview image.

  It loads nothing from other sites and never calls the GitHub API.

- The README was rewritten for the public repository: badges, downloads from the
  latest release, screenshots, a generator guide, the safety model and current
  limits.
- `docs/images/` holds screenshots of real app screens (WebP) and
  `social-preview.jpg` for link previews and the repository's social preview.

### Changed

- Download links in the README and on the project page point to
  `releases/latest/download/<file>`, so they stay valid for every release without
  edits. The private-repository notices are gone.
- Release builds use less of the account's Actions minutes and storage:
  - Both macOS DMGs build on Apple Silicon runners. The Intel one is
    cross-compiled, and every app binary must report exactly the requested
    architecture before it is staged.
  - Release builds no longer save dependency caches, which a later tag could never
    restore.
  - Installer artifacts are kept for one day instead of 14.
- The Pages workflow runs only when the site or its workflow changes. Its
  validation checks the latest-release links and that every referenced image
  exists.
- Dependabot checks for updates monthly instead of weekly.
- Dependencies were updated:
  - frontend: React 19.3.1, `@tauri-apps/api` 2.12.4, `@tauri-apps/cli` 2.12.3,
    `@tauri-apps/plugin-dialog` 2.8.3, Vitest 5.0.5, Prettier 3.9.10,
    typescript-eslint 8.71.2 and jsdom 30.1.3, among others;
  - Rust: tauri-build 2.7.2, tauri-plugin-dialog 2.8.3, tokio 1.53.3,
    serde_json 1.0.154 and uuid 1.28.0.
- Examples, placeholders and tests use generic ticket keys.
- The Generate dialog's repository hint no longer claims the AI never writes. It is
  asked to read the repository without changing it, but it runs with the chosen
  profile's permissions.

## [0.1.16] - 2026-10-20

### Added

- Agent Profiles have a **Permissions** setting, passed only as CLI flags (no
  Claude Code, Codex or project settings file is ever written):
  **Use Claude Code / Codex settings** (default, no flag), **Allowed tools**
  (Claude Code `--allowedTools`, on top of what its settings allow) and
  **Full access** (Claude `--permission-mode bypassPermissions`, Codex
  `--dangerously-bypass-approvals-and-sandbox`). Codex has no tool allow-list,
  so it offers only its settings and full access. Saving Full access asks for
  confirmation; it is never a default.
- Agent nodes can declare the tools they need (`requiredTools`, Claude Code allow
  rules) in the inspector, Simple JSON and templates. Template import, the open
  workflow and the start-run form list declared tools the chosen profile does not
  grant and offer to add them. Template and document versions stay 1, so earlier
  exports import unchanged.
- Runs marks a step whose tools were refused, lists each refused call with the
  allow rule that would admit it, and offers to add the missing rules to the
  step's profile.

### Changed

- Profiles saved before v0.1.16 read as **Use Claude Code settings**, so upgrading
  widens no permissions.
- A workflow whose Agent node runs on a full-access profile (or one whose extra
  arguments bypass permission checks) lists the high-risk automation category
  **Run AI CLI with full access**; its schedules need the trusted opt-in, and the
  trust message names the risk.
- Dark theme: buttons have a visible resting border and fill, ghost buttons an
  outline, cards a distinct edge, and selected tabs and segments (Usage
  breakdown, Last 7 / 30 days, selected chips) a filled accent state. The light
  theme is unchanged.

### Fixed

- A Claude agent whose tool calls were refused no longer reports success. Headless
  `claude -p` refuses tools its settings do not allow, ignores
  `defaultMode: bypassPermissions` from a project's settings file, and still ends
  with `"subtype":"success"`. Orchevia now reads the result's `permission_denials`,
  fails the node with the `permissionDenied` failure kind, and names each refused
  tool with the rule that would admit it (`mcp__<server>`,
  `Bash(<command prefix> *)`, or the tool name). Failure routes and recovery work
  as for other agent failures; the node is not retried automatically.
- Text-output Claude runs (profiles whose extra arguments choose the output or
  input format) say in their output note that refused tools go undetected.
  Codex `exec --json` reports no event for a sandbox-blocked command, so Codex
  refusals stay undetected; see [refused tool calls](docs/agents.md#refused-tool-calls).

## [0.1.15] - 2026-10-15

### Added

- Inbox **Open run** now opens the exact run in Runs with its details selected:
  it fetches by run ID (so older runs outside the recent 100 still resolve,
  including runs whose workflow was deleted), retains the selected run across
  list refreshes, guards navigation/selection races, blocks duplicate clicks,
  and marks the notification read only after successful committed navigation.
  Missing runs and backend failures surface an error and leave the item unread.
  The workflow canvas overlay path (`Show on canvas`) is unchanged.
- Usage date presets (Last 7 / 30 days), a reset-filters action, and inline
  validation that blocks summary requests for invalid or reversed ranges.
- An expandable daily data table (day, runs, attempts, reported USD subtotal)
  backing the activity chart, plus a Workflow / AI profile / Provider & model
  tabbed breakdown, thousands separators, right-aligned tabular numerals, and
  two-decimal USD with exact precision in tooltips.
- Subscription settings now track unsaved changes, disable Save while clean or
  saving, confirm fee/extra removal, and report save failures without claiming
  success or losing drafts.

### Changed

- The daily activity chart is a bounded-height panel with a labeled attempts
  axis, integer ticks, gridlines, a zero baseline, capped bar widths, adaptive
  date labels, and explicit zero-filled UTC days — sparse activity no longer
  implies consecutive dates, and zero-attempt days draw no bar.
- Usage overview cards carry one prominent value each with CLI-reported
  coverage stated alongside; lengthy accounting explanations moved into
  disclosures. `Unknown USD` is now `Attempts missing USD`; provider rows show
  only reported cache/reasoning metrics with full counters behind disclosure.
- Inbox rows use a dedicated kind/content/actions layout with a restrained
  read/unread treatment instead of dimming the whole card.
- Shared table headers, row hover, numeric alignment, and light-theme form
  error contrast were polished without changing the dark-first identity.

### Fixed

- Zero-attempt days no longer render a positive-looking bar in the usage chart.
- Selected older runs can no longer be dropped from Runs by a list refresh or
  poll, and a late Inbox navigation can no longer override a newer selection.
- Subscription fee/extra inputs use labeled field groups with stable alignment
  and narrow amount/percentage widths instead of stretching full-width.
- Inbox waits for run details before navigating, so the Runs mount refresh cannot
  cancel notification read marking. Late list refreshes and transient retention
  failures preserve the selected older run.
- Unreported overview tool/subagent counts stay unknown; long-range charts retain
  readable axes, and the daily table preserves later activity beyond the chart cap.
- Subscription loading failures can be retried, draft controls lock during loading
  and saving, and breakdown tabs support keyboard navigation.

## [0.1.14] - 2026-10-12

### Added

- One floating start-run form replaces the inline inputs panel and the separate
  run-options dialog: inputs, dry-run fixtures and per-run limit overrides share
  a single explicit Start/Cancel flow. Workflows without inputs still review the
  effective limits before starting. The toolbar **Run options** button is now
  **Usage limits**, editing the workflow's saved limits; every run snapshots its
  effective values so later edits never change an existing run.
- Saved workflow-wide usage controls: an enforced Agent-attempt budget plus
  advisory tool-call, subagent and spend allowances. Dispatch reserves capacity
  before parallel siblings run, retries and loop visits count, and reused or
  simulated results are never charged. Exhaustion pauses the run durably with
  partial output preserved; only an explicit extension or cancellation resumes
  it, and ordinary approval cannot clear it. Per-node advisory allowances and a
  single injected policy per Agent invocation carry the bounds to the CLI.
- Honest capability labels per provider: only the run attempt budget is
  Orchevia-enforced; CLI turns, tools and subagents are advisory guidance plus
  observed stream counts (Claude `--max-turns` counts turns, not tools;
  `--max-budget-usd` is an estimate that can overshoot; Codex reports no USD).
  Incomplete or budget-limited reviews never emit success markers, approvals or
  publications for unfinished work.
- A **Usage & costs** page after Environment: date range, workflow/provider/model
  filters, daily chart, workflow, AI profile and model tables, and a compact Runs summary
  linking to it. History aggregates in the backend over every stored run (never
  a capped recent list) with UTC-day grouping. Subscription fees you enter,
  CLI-reported API estimates with source and coverage, and an optional labeled
  allocation stay in separate lanes; thin history reports **Insufficient
  history** instead of fabricated rates.
- Hovering or keyboard-focusing a node highlights its directly incoming and
  outgoing connections without touching selection, labels, accents or run-status
  colors. Each workflow's pan/zoom persists locally and restores on return;
  without a saved viewport the graph opens with a centered fit.

### Changed

- Document v1 Simple JSON round-trips workflow limits and per-node allowances;
  generation assistance preserves existing limits and allowances instead of
  erasing them. New `usage_summary`, `continue_usage_run` and
  `adapter_capabilities` backend commands back the page and the dialogs, with
  matching browser-mock behavior. New `usage.*` settings keys store subscription
  fees, extras, allocation share and method.
- AI profile run counts, execution time and CLI-reported cost coverage now live in
  **Usage & costs**; Agents focuses on profile configuration. Historical profile
  attribution uses each run's saved workflow, retaining deleted or unknown identities.

### Fixed

- Parallel Agent siblings can no longer each spend the same remaining attempt
  allowance; resumed, approved and continued runs keep one budget while recovery
  starts a new one without re-charging reused results.
- Ordinary and session-managed retries share the same atomic attempt gate; pause
  records and undispatched work do not consume attempts. Saved API-estimate limits
  apply to dispatch, and continuing a guard returns control to the desktop while
  execution resumes in the background.
- Structured provider-limit errors and incomplete CLI responses stop dependent
  work instead of following a failure route that could publish an unchecked result.
  Explicit local timeouts retain their configured retry and recovery behavior.
- Usage history retains distinct loop visits, accounts for provider-specific cache
  tokens, and exposes missing counter coverage. Subscription allocations remain
  explicit fee pools rather than prices derived from filtered workflow activity.
- Pending start/save/continue dialogs cannot dismiss via Escape or their close
  button; keyboard focus highlights the actual canvas node. Large workflows can
  fit below 30% zoom, and corrupt viewport storage can recover on the next move.

## [0.1.13] - 2026-10-09

### Changed

- Runs place review findings beside each originating agent's latest successful
  step, retaining deduplicated source attribution. Finding titles, paths, suggested
  fixes, code and tables wrap within the available width.
- CLI dollar values move into collapsed usage details and are labeled estimated
  API value, with subscription billing and remaining quota explicitly separate.
  Empty dollar summaries are hidden; missing reports still mark estimates partial.
  The optional reported-USD guard retains its behavior with clearer estimate wording.
- Expanded live stdout, stderr and agent activity follow the newest output. Scrolling
  up pauses following; **Follow latest** resumes it. The expand button says **Show
  full output**, avoiding a newline count that does not match wrapped screen lines.

### Fixed

- Bottom-left notifications slide in and out from the left and hold their exit
  position until removal, preventing a return to their resting appearance. Removal
  follows animation completion, with a reduced-motion/timer fallback.
- Expanding the last step's agent activity works on the first click.
- Runs detail columns can shrink to fit long findings and output instead of
  expanding the page horizontally.

## [0.1.12] - 2026-10-08

### Added

- Ordinary Claude and Codex Agent nodes use structured CLI output, so Runs, timelines
  and the reported-spend guard receive CLI token counts (and Claude's USD) without a
  session group. Node output is the clean final response, as for session groups (the
  trailing newline of text mode is no longer included). Profiles whose extra arguments
  choose their own output format keep text mode (Claude profiles with their own
  `--input-format` also keep the prompt as an argument), and Runs explains the missing
  usage. Stray non-JSON lines are kept as activity instead of failing the node.

### Changed

- Desktop launches resolve the login shell's `PATH` once in the background (5 s
  limit, safe fallback) and give it to every CLI, Git, GitHub, MCP, generation and
  probe process, so nvm/fnm installs and their `node` interpreter are found. More
  install locations are checked, files must be executable, lookups are cached and
  Environment/Agents **Refresh** re-resolves. Only `PATH` is imported; a launch from a
  terminal keeps that terminal's `PATH`. Tool detection and profile tests no longer
  block the window.
- Claude and Codex prompts travel on stdin instead of one command-line argument,
  avoiding the 128 KiB argument limit and process-list exposure. Previews show
  `<prompt via stdin, N chars>`; Custom CLI profiles are unchanged.
- Runs reloads a finished selected run only when its results can change, refetches
  findings only for the selected run's own new results and ignores late findings
  after a selection change. Markdown output is parsed once per text, and branch
  suggestions wait 250 ms for repository path typing to pause.

### Fixed

- Cancel, timeouts, MCP shutdown and app exit stop a CLI's whole process group on
  Linux and macOS (SIGTERM, 2 s grace, SIGKILL), so shells, MCP servers and
  `npx`/`uvx` descendants no longer survive; a CLI that ignores SIGTERM is stopped
  after the grace period. MCP calls return on timeout even when a descendant holds the
  pipe. Partial output is kept.

## [0.1.11] - 2026-10-08

### Added

- Fixture-driven Dry run uses the native scheduler to exercise branches, joins,
  bounded loops, retries and approvals without running developer CLIs or integrations.
  Missing fixtures fail explicitly; test history is labeled and excluded from spend,
  actionable findings and verified project knowledge.
- Failed-run recovery previews the original snapshot and requires an explicit
  reuse, replay or skip choice for every tool step. Linked runs preserve inputs,
  invalidate graph/data/context dependents and retain unaffected approval decisions.
- Runs include a common-axis timeline for overlapping attempts, visits and approval
  waits, with CLI-reported USD and unknown/partial coverage.
- Optional reported-USD spend guard pauses further tool dispatch after in-flight
  work drains. Continue with a higher threshold, disable the guard explicitly or
  cancel; decisions survive restart and reject stale requests.

### Changed

- Browser execution covers branch/join/loop routing for the new controls and
  persists snapshots, fixtures and recovery provenance. It remains simulated.
- Reused results are attributed to their source and do not resume source agent
  conversations or count as new execution time/spend.

## [0.1.10] - 2026-10-06

### Added

- Optional Claude/Codex session groups for related Agent nodes within a run,
  isolated by exact profile and working directory, serialized and bounded by a
  configurable turn limit. Successful sessions survive approval pauses.
- Selected context handoffs with a combined character budget and marked head/tail
  excerpts. Stored run logs retain their existing capture limits.
- Inspector and Simple JSON controls; generation and workflow assistance guidance
  for short follow-ups, independent reviews and per-item loop context.
- Runs show fresh/resumed context, CLI-reported token/cache/cost fields when
  supplied, and separate captured agent activity. Browser execution is simulated.
- Wizard recommendation **Claude — General purpose**, Opus with medium effort,
  preserving existing profiles with that name or role.

### Changed

- New built-in templates and AI workflow samples use bounded predecessor handoffs
  and implementation/fix session groups where useful; independent reviewers stay
  fresh. Existing saved workflows opt in without a schema migration.
- Managed nodes decode structured CLI streams into clean final output for conditions.
  Failed resumed turns are never automatically retried; later group members start
  fresh. Fresh attempts retain explicitly configured retry policies.

## [0.1.9] - 2026-10-05

### Changed

- Notifications, warnings, errors and workflow save feedback stack at the bottom-left
  above dialogs without shifting content. Information fades after five seconds;
  warnings and errors stay until dismissed. New Inbox events use the same feedback.
- AI Agent inspectors show the configured profile, CLI, model and effort, and explain
  missing profiles or unresolved imported roles. Using a template reports its selected
  profiles; manually selecting a profile clears the unresolved role.

### Fixed

- Setup wizard and workflow assistance can read and save the default assistance
  profile in the desktop app. Browser settings now mirror desktop access/validation.
- Watcher and schedule badges align vertically with their shared delete controls.

## [0.1.8] - 2026-10-05

### Added

- Reviewable local CLI assistance for existing workflows, with a configurable
  Workflow Assistance profile, developer instructions, project playbook and
  latest matching run failure context. Applying a preview never starts a run.
- Direct Simple JSON or Advanced workflow JSON import into a new template.
- Watcher last/next-check status, quiet/error outcomes and automation provenance.

### Changed

- Arrange uses dependency layers, branch/join centering, measured dimensions and
  loop entry order in both directions. Canvas controls have a translucent bar.
- Workflow/node edits autosave with saving/saved/error feedback and retry; local
  drafts survive refreshes and navigation. Redundant editor Save buttons removed.
- Project suggestions also observe new test/lint/build steps through existing
  review controls; repository playbooks remain isolated and accepted-only.
- Formatted reports render tables, nested lists, headings, code and safe links.

### Fixed

- Right-align workflow actions with responsive wrapping and reserve watcher
  card space for both the Enabled badge and shared delete control.
- Refresh Runs on every navigation entry, preserve selection and reject stale
  refresh responses while keeping one non-overlapping polling loop.
- Enforce GitHub requested-review scope, revision deduplication, bounded watcher
  dispatch and schedule overlap controls; preserve accepted partial dispatches.
- Prevent one-time schedules from repeatedly firing and preserve due work on
  scheduler startup instead of advancing it before evaluation.

## [0.1.7] - 2026-10-04

### Added

- A command-only getting-started guide and portable Hello Orchevia workflow,
  practical workflow recipes, setup troubleshooting, and expanded project-site
  explanations of authoring, approvals, project memory, and product boundaries.

### Changed

- Preserve newer editor drafts during saves, serialize saves per workflow, and
  scope validation and run-input review to the selected workflow.
- Replace historical release instructions with a maintained merge, tag and
  installer-verification guide; align permanent installer links with v0.1.7.

### Fixed

- Cancel scheduled and watcher-started runs through the same controls as manual
  runs, retaining partial output.
- Read native GitHub PR checks using supported CLI fields and normalize pending,
  failed, cancelled and skipped checks without losing CLI errors.
- Preserve unhandled watcher feedback after a failed poll or run start, and
  report actual Git tracking ahead/behind counts.
- Record unreachable nodes as skipped so warning-only graphs complete and joins
  and approval replay remain consistent.
- Assign newly created Agent Profiles to accepted generated workflow steps instead
  of saving unresolved roles.
- Prevent older save responses from replacing newer edits or another workflow's
  validation, and prevent input values from carrying across workflows.

## [0.1.6] - 2026-10-03

### Added

- Simple workflow JSON with readable keys, full configuration, portable template
  exports, and an Advanced view preserving existing raw JSON compatibility.
- Editable repository playbooks for commands, conventions, reviewers and reusable
  templates; evidence-backed suggestions and explicit successful-run promotion.
- Recommended Claude/Codex profiles matching the tested model and effort choices,
  including separate exact selections for reviewers sharing the same role.

### Changed

- Arrange graphs vertically by default with dependency ranks, branch lanes,
  bounded loop groups, measured node sizes and an explicit horizontal option.
- Make all nine built-in templates language neutral; project tests use a required
  command input. Browser preview supports persisted templates and memory.
- Prefer supported native workflow operations in generation, preserve explicit
  CLI restrictions, include accepted project knowledge and all profile choices,
  and explain unsupported Command fallbacks and AI profile bypasses.

### Fixed

- Open the exact immutable run graph from Inbox or Runs, with read-only result
  inspection and guarded navigation; read notifications leave the unread view.
- Remap spaced references when cloning templates while preserving MCP and condition
  literals, reject malformed editor values, preserve Command argument boundaries
  during interpolation, and reject effective blank required inputs before execution.
- Keep cancelled run navigation unread and preserve working directories and JSON
  edit observations in project-memory suggestions.
- Synchronize canvas nodes after external JSON edits and preserve existing
  reviewer selections ahead of role defaults.

## [0.1.5] - 2026-10-01

### Changed

- Validate existing workflow edits with actionlint and delivery tests without
  rebuilding unchanged frontend or native code; unfamiliar inputs still run both stacks.
- Compile and test all Linux desktop targets once with production default features,
  and save isolated PR dependency caches for later updates of the same PR.
- Include the grouped Actions upgrades for Node setup, artifact downloads, and Pages.
- Align application versions and current installer/checksum links to 0.1.5.

### Fixed

- Avoid the slow Azure APT mirror observed during the 0.1.4 Linux release, while
  retaining signed Ubuntu sources, security updates, and packaging/media dependencies.
- Add APT timing output and bounded connection retries to diagnose future setup delays.

## [0.1.4] - 2026-10-01

### Changed

- Gate frontend and native CI by changed inputs, replace routine installer matrices
  with Linux desktop checks, and keep all three release architectures on tag builds.
- Deploy Pages only for site changes, group Actions dependency updates, and improve
  Rust cache scopes while preserving required-check conclusions and security updates.
- Prepare version 0.1.4 with direct versioned installer and checksum links; remove
  older download links and the private CI badge.

### Fixed

- Capture verbose packaging diagnostics, retain dependency caches on release-build
  failure, and retry a failed installer upload once without recompiling.
- Require all four installers before publication and validate workspace Cargo lock
  versions against application manifests.

## [0.1.3] - 2026-09-30

### Changed

- Updated the Rust and frontend dialog plugins together to 2.8.0, including
  the Rust plugin and filesystem dependencies.
- Added authenticated installer links to the README and clarified that the
  repository and downloads will be public soon on the project page.

### Fixed

- Removed public release polling and unavailable download controls from the
  project page while the repository remains private.

## [0.1.2] - 2026-09-30

### Changed

- Updated the Rust and frontend Tauri packages together to 2.12, along with
  tauri-build, thiserror, TypeScript 6, esbuild, and Node.js types.

## [0.1.1] - 2026-09-29

### Changed

- Updated Rust, frontend, and GitHub Actions dependencies, retaining a TypeScript
  version supported by the current lint toolchain.
- Clarified public download and GitHub Pages availability in the README and site.

### Fixed

- Adapted component state handling to the newer React Hooks lint rules.
- Kept the Vite build's esbuild minifier available after the Vite upgrade.

## [0.1.0] - 2026-09-28

First beta tag. Public installers depend on a successful release workflow and
repository release access.

### Added

- Local desktop application for Linux and macOS, built with Tauri, React, and Rust.
- Visual workflows with Command, AI Agent, Git, GitHub, Jira Ticket, MCP Tool,
  Condition, Human Approval, Start, and End nodes.
- Parallel execution, joins, failure routing, bounded retries and guarded loops,
  workflow inputs, repository defaults, and per-node timeouts up to 12 hours.
- Claude Code, Codex, and custom CLI profiles with models, reasoning effort,
  optional skills, local discovery, and command previews.
- Goal-to-workflow generation grounded in an optional repository, using configured
  profiles and discovered MCP tools; editable previews, setup checklists, and
  repair guidance. Accepting a proposal never starts execution.
- Live per-node output, formatted reports, cancellation, durable human approvals,
  run history, and normalized review findings.
- Reusable built-in and user templates, JSON import/export, local preference memory,
  schedules, GitHub watchers, a notification inbox, and optional tray background mode.
- Setup wizard, tool detection, Jira MCP guidance, dark/light/system themes,
  accessible sidebar controls, and shared dialogs with keyboard focus handling.
- Contributor guides, security documentation, and a responsive project page with
  OS-aware downloads that appear when public release assets are available.
- PR checks and installer builds for Linux, Apple Silicon macOS, and Intel macOS;
  tagged releases with stable asset names, checksums, and version consistency checks.

### Fixed

- Verbose process output is drained while commands run and captured within limits;
  Unicode truncation preserves valid text.
- Custom CLI arguments precede the final prompt; browser previews include model,
  effort, skills, additional arguments, and referenced variables.
- Approval decisions are claimed atomically so repeated requests cannot restart
  the same paused work or decide a later gate; each run keeps its initial workflow definition, active
  workflows cannot be deleted, and run action errors are shown in the interface.
- Interval schedules and dirty-checkout settings use consistent camelCase
  fields across Rust and TypeScript, with compatibility for earlier saved data.
- Invalid schedule offsets and poisoned database locks report errors instead of
  panicking; run controls preserve cancellation during resumed execution.
- Test tooling is updated to the patched Vitest release; CI uses Node.js 22
  and a compatible Ubuntu indicator dependency set.
- Frontend development ignores native build output, preventing unrelated page
  reloads while Rust checks or installer builds run.
- Workflow generation preserves supported native operations and flags missing
  setup or unsupported actions rather than silently substituting them.
- Generator setup guidance matches the Jira MCP Cloud variables `JIRA_URL`,
  `JIRA_USERNAME`, and `JIRA_API_TOKEN`.
- Selected workflow nodes use a crisp outline and distinct kind colors; long
  generator explanations, run output, and history are expandable and scrollable.

### Known limitations

- macOS installers are unsigned and not notarized.
- Automation requires Orchevia to remain running; closing the window keeps it
  active only when background mode is enabled.
- Browser development uses a simulated backend and cannot run local CLIs.
- Skill discovery is metadata only; verify skill invocation with a small workflow.
- Commands are not sandboxed. CLI output is stored locally and can contain
  sensitive information; review logs before sharing them.

[Unreleased]: https://github.com/iazaran/orchevia/compare/v1.2.1...HEAD
[1.2.1]: https://github.com/iazaran/orchevia/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/iazaran/orchevia/compare/v1.1.1...v1.2.0
[1.1.1]: https://github.com/iazaran/orchevia/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/iazaran/orchevia/compare/v1.0.2...v1.1.0
[1.0.2]: https://github.com/iazaran/orchevia/compare/v1.0.0...v1.0.2
[1.0.0]: https://github.com/iazaran/orchevia/compare/v0.8.0...v1.0.0
[0.8.0]: https://github.com/iazaran/orchevia/compare/v0.7.6...v0.8.0
[0.7.6]: https://github.com/iazaran/orchevia/compare/v0.7.5...v0.7.6
[0.7.5]: https://github.com/iazaran/orchevia/compare/v0.7.4...v0.7.5
[0.7.4]: https://github.com/iazaran/orchevia/compare/v0.7.3...v0.7.4
[0.7.3]: https://github.com/iazaran/orchevia/compare/v0.7.2...v0.7.3
[0.7.2]: https://github.com/iazaran/orchevia/compare/v0.7.0...v0.7.2
[0.7.0]: https://github.com/iazaran/orchevia/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/iazaran/orchevia/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/iazaran/orchevia/compare/v0.5.3...v0.6.0
[0.5.3]: https://github.com/iazaran/orchevia/compare/v0.5.2...v0.5.3
[0.5.2]: https://github.com/iazaran/orchevia/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/iazaran/orchevia/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/iazaran/orchevia/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/iazaran/orchevia/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/iazaran/orchevia/compare/v0.3.3...v0.4.0
[0.3.3]: https://github.com/iazaran/orchevia/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/iazaran/orchevia/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/iazaran/orchevia/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/iazaran/orchevia/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/iazaran/orchevia/compare/v0.1.24...v0.2.0
[0.1.23]: https://github.com/iazaran/orchevia/compare/v0.1.22...v0.1.23
[0.1.22]: https://github.com/iazaran/orchevia/compare/v0.1.21...v0.1.22
[0.1.21]: https://github.com/iazaran/orchevia/compare/v0.1.20...v0.1.21
[0.1.20]: https://github.com/iazaran/orchevia/compare/v0.1.19...v0.1.20
[0.1.19]: https://github.com/iazaran/orchevia/compare/v0.1.18...v0.1.19
[0.1.18]: https://github.com/iazaran/orchevia/compare/v0.1.17...v0.1.18
[0.1.17]: https://github.com/iazaran/orchevia/compare/v0.1.16...v0.1.17
[0.1.16]: https://github.com/iazaran/orchevia/compare/v0.1.15...v0.1.16
[0.1.15]: https://github.com/iazaran/orchevia/compare/v0.1.14...v0.1.15
[0.1.14]: https://github.com/iazaran/orchevia/compare/v0.1.13...v0.1.14
[0.1.13]: https://github.com/iazaran/orchevia/compare/v0.1.12...v0.1.13
[0.1.12]: https://github.com/iazaran/orchevia/compare/v0.1.11...v0.1.12
[0.1.11]: https://github.com/iazaran/orchevia/compare/v0.1.10...v0.1.11
[0.1.10]: https://github.com/iazaran/orchevia/compare/v0.1.9...v0.1.10
[0.1.9]: https://github.com/iazaran/orchevia/compare/v0.1.8...v0.1.9
[0.1.8]: https://github.com/iazaran/orchevia/compare/v0.1.7...v0.1.8
[0.1.7]: https://github.com/iazaran/orchevia/compare/v0.1.6...v0.1.7
[0.1.6]: https://github.com/iazaran/orchevia/compare/v0.1.5...v0.1.6
[0.1.5]: https://github.com/iazaran/orchevia/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/iazaran/orchevia/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/iazaran/orchevia/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/iazaran/orchevia/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/iazaran/orchevia/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/iazaran/orchevia/releases/tag/v0.1.0
