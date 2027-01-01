# Business apps

A step can look something up in the programs of your business, or prepare something there: find a
customer, list unpaid invoices, write a draft invoice, add a row in Excel. You choose the app and
the action by name, fill in a small form and connect the app once. No AI takes part, and you need
no technical knowledge.

> **In 1.5.0**, 31 apps offer 108 actions. We used the providers’ documentation and tested
> with local stand-ins. **None has been tested with a real account.** Start with a read,
> check the result in the app and rehearse any change first.

## Find an action

Write what you want in your own words, such as `draft invoice`, `Odoo` or `Who owes me money?`. The
search understands English, French, Dutch, German and Spanish, whatever the language of the app is.
It works the same in each of these places:

- **Home**: while you write a task, up to three actions show under **Ready without AI**. The button
  **Apps** shows all business apps and what each one can do.
- **Search** (`Ctrl+K`, on a Mac `⌘K`): every app and every action is a result.
- **Add a step** in a workflow.
- **Settings → Apps → + Add an app**.

On Home and in Search, an action opens a new workflow with that action and a message with its result.
What your words say already is filled in: “overdue invoices” lists only those that are too late.
Nothing runs, connects or sends anything until you do it, and you can change every step.

When you name an app, you get only its own actions. When you name a product that has no ready action,
such as Google Drive, Orchevia says so. It then offers the setup for an AI step, if there is one, or
the search in the public list. It does not show the app of another company instead.

## Add a step

1. In a workflow, choose **Add a step** and type what you want: `draft invoice`, `customer`,
   `booking`, `excel row`. An action that fits all your words comes before a step with AI, and
   those of an app that you connected come first. Or choose **Look something up in a business app** or **Create something in
   a business app**.
2. Choose the connection. If there is none, press **Connect** in the step.
3. Fill in the fields. What the action needs comes first, and the rest is under **More you can fill
   in**. **Insert a result or input** takes a value from an earlier step.
4. An action that only reads has **Try it now**: it asks the app once and shows what later steps get.
   An action that adds or changes something has **Rehearse the workflow** instead. A
   [rehearsal](./execution.md#rehearse-a-workflow) shows what the step would do, without doing it.

You can also describe the work to your AI. The one that drafts gets the ready actions of every app
that you name. When you name none, it gets a few that fit the words of your request, such as “list
unpaid invoices”, as possible matches. Those of an app that you connected come first. It must not
take another app than the one you name, and when it cannot know where the data is, the draft asks for
a file and says so.

The preview of the draft asks for the connections: once for all steps of an app. The only connection
there is stands there already. If there is none, press **Connect**. The draft stays while you
connect, also when you cancel. On a paired phone, connect the app on the computer first.

## Connect an app

Press **Connect** in a step, or open **Settings → Apps → Business apps**. The window says where the
app shows its key. Paste it and press **Connect**: Orchevia asks the app whether the key works before it keeps
it. **+ Add an app** marks the apps that are connected or set up already, and opens them. HubSpot,
Pipedrive, Stripe, Excel, GitHub, GitLab, Airtable and Slack can be used in two ways there: with ready actions, without AI, or as
tools for an AI step. The two are set up separately.

- The key stays in the password store of your computer and goes only to that app. It is not in
  workflows, exports, backups or the web version.
- **One connection works in one company.** When a key opens several, you choose one. For another
  company, make a second connection. Where the app tells the company of a key, Orchevia checks
  before a change that it is still the same one.
- Give the key only the rights that your steps need. Each action says which ones.
- **Microsoft** has no key. You sign in on the page of Microsoft with the account that also reads
  your mail, and allow each app when you need it. The account needs a mailbox.
- **Sage** has no key for one person either. You register a free app for yourself at
  developer.sage.com, with the callback address that the window shows, and then sign in.

## Apps and actions

| App                                                                                                                           | Only reads                                                                                           | Adds or changes                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| [Odoo](https://www.odoo.com/documentation/19.0/developer/reference/external_api.html)                                         | Find a customer; List unpaid invoices; List bills from suppliers; List orders                        | Add a customer; Create a draft invoice                                           |
| [Pennylane](https://pennylane.readme.io/docs/generating-my-api-token)                                                         | Find a customer; List unpaid invoices; List supplier invoices; Save an invoice as a file             | Add a customer; Create a draft invoice                                           |
| [Billit](https://docs.billit.be/docs/authentication)                                                                          | Find a customer or supplier; List unpaid invoices; List purchase invoices; Save an invoice as a file | Add a customer or supplier; Create an invoice that is not sent                   |
| [Lexware Office](https://developers.lexware.io/docs/)                                                                         | Find a customer or supplier; List unpaid invoices; List draft invoices; Save an invoice as a file    | Add a customer; Create a draft invoice                                           |
| [sevdesk](https://api.sevdesk.de/)                                                                                            | Find a customer or supplier; List unpaid invoices; Save an invoice as a file                         | Add a customer                                                                   |
| [Moneybird](https://developer.moneybird.com/authentication)                                                                   | Find a customer or supplier; List unpaid invoices; Save an invoice as a file                         | Add a customer; Create a draft invoice                                           |
| [Sage Accounting](https://developer.sage.com/accounting/docs/v1.0.0/guides/quick-start.md)                                    | Find a customer or supplier; List unpaid invoices                                                    | Add a customer or supplier; Create a draft invoice                               |
| [Holded](https://www.holded.com/es/desarrolladores/autenticacion)                                                             | Find a customer or supplier; List unpaid invoices                                                    | Add a customer                                                                   |
| [Excel](https://learn.microsoft.com/graph/api/resources/excel)                                                                | Read the rows of a table                                                                             | Add a row to a table                                                             |
| [OneDrive](https://learn.microsoft.com/graph/api/resources/onedrive)                                                          | List the files in a folder; Get a file                                                               | Save a file                                                                      |
| [SharePoint](https://learn.microsoft.com/graph/api/resources/sharepoint)                                                      | List the files in a folder; Get a file                                                               | Save a file                                                                      |
| [Outlook calendar](https://learn.microsoft.com/graph/api/resources/calendar)                                                  | List appointments                                                                                    | Add an appointment                                                               |
| [Microsoft To Do](https://learn.microsoft.com/graph/api/resources/todo-overview)                                              | List tasks                                                                                           | Add a task                                                                       |
| [WooCommerce](https://developer.woocommerce.com/docs/apis/rest-api/v3/orders/)                                                | List orders; Find a customer                                                                         | Change the status of an order; Add a note to an order                            |
| [Stripe](https://docs.stripe.com/keys/restricted-api-keys)                                                                    | List invoices; Find a customer                                                                       | Add a customer                                                                   |
| [HubSpot](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/account-service-keys)         | Find a contact; Find deals                                                                           | Add a contact; Add a deal; Move a deal to another stage; Add a note to a contact |
| [Pipedrive](https://pipedrive.readme.io/docs/how-to-find-the-api-token)                                                       | List deals; Find a person                                                                            | Add a deal; Change a deal; Add a person; Add a note to a deal                    |
| [Todoist](https://developer.todoist.com/api/v1/)                                                                              | List projects; List active tasks; List sections; List section tasks                                  |                                                                                  |
| [Asana](https://developers.asana.com/reference/gettasksforproject)                                                            | List workspaces; List projects; List project tasks; List sections; List section tasks                |                                                                                  |
| [GitHub](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) | List repositories; List open pull requests                                                           |                                                                                  |
| [GitLab](https://docs.gitlab.com/user/profile/personal_access_tokens/)                                                        | List projects; List open merge requests                                                              |                                                                                  |
| [Airtable](https://airtable.com/developers/web/api/authentication)                                                            | List bases; List tables; List records                                                                |                                                                                  |
| [ClickUp](https://developer.clickup.com/docs/authentication)                                                                  | List workspaces; List spaces; List tasks                                                             |                                                                                  |
| [Brevo](https://developers.brevo.com/docs/getting-started)                                                                    | List contact lists; List contacts                                                                    |                                                                                  |
| [Clockify](https://docs.clockify.me/)                                                                                         | List workspaces; List projects                                                                       |                                                                                  |
| [Conversations](https://github.com/iazaran/orchevia/blob/main/docs/messages.md)                                               | Read a conversation; List conversations                                                              | Answer in a conversation; Hand a conversation over to a person                   |
| [Slack](https://docs.slack.dev/app-manifests/)                                                                                | List conversations                                                                                   | Send a message                                                                   |
| [WhatsApp Business](https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started)                    | List conversations                                                                                   | Send a message; Send an approved template                                        |
| [WhatsApp with Twilio](https://www.twilio.com/docs/whatsapp/self-sign-up)                                                     | List conversations                                                                                   | Send a message; Send an approved template                                        |
| [Telegram](https://core.telegram.org/bots#how-do-i-create-a-bot)                                                              | List conversations                                                                                   | Send a message                                                                   |
| [Discord](https://docs.discord.com/developers/quick-start/getting-started)                                                    | List conversations                                                                                   | Send a message                                                                   |
| [Microsoft Teams](https://learn.microsoft.com/microsoftteams/platform/concepts/build-and-test/teams-developer-portal)         | List conversations                                                                                   | Send a message                                                                   |

**Conversations** is no app to connect. Its steps answer people on any of the services for messages that
you connected. [Messages from customers](./messages.md) explains it, with the setup of each service.

### Read a list without AI

On Home, type `GitHub pull requests` and choose **List open pull requests**. Connect a token limited to the repository, with permission to read pull requests. Enter the owner and the repository name separately, then run the step. Use the returned titles, authors and links in a report. This does not need a local clone. The GitHub steps for a checked-out project still use the GitHub CLI.

- On GitLab.com, **List projects** gives you the numeric project ID for **List open merge requests**.
- In Airtable, start with **List bases**, then **List tables**. Use the two IDs for **List records**. Each row keeps the table’s own field names as JSON in **Notes**.
- For ClickUp, copy the list ID from ClickUp to read open tasks. A space ID and a list ID are different.
- In Brevo, **List contact lists** shows the groups. **List contacts** reads account contacts, including email addresses. Share results only with the people who need them.
- For Clockify’s global service, choose the workspace ID from **List workspaces** to read its projects.

These 14 actions only read. Give each connection the smallest access it needs and check the note on a result before treating it as the complete list.

### Read a project without AI

On Home enter **Todoist tasks** or **Asana tasks**, choose the action and connect
a personal API token on your computer. The token goes in the credential store.
These nine actions only read, even when the token itself allows changes.
These new actions were checked against local stand-ins. Try them on a small project first.

- **Todoist** can list active tasks across projects. To narrow the list, use **List projects** first and
  copy the project ID. Priority 4 in the API appears as P1. A task with a fixed time uses its own
  time zone for the calendar day when the zone is recognized.
- **Asana** needs a project ID. Get the workspace ID with **List workspaces**, then use **List projects**.
  A task can be open or completed. An unassigned task has no person.
- For one section, use **List sections** with the project ID. Copy a section ID to
  **List section tasks**. This reads open tasks in Todoist and both open and completed
  tasks in Asana. Both fields are required in their respective steps.
- **Due date** uses the calendar day supplied by Asana or calculated for Todoist. Where no
  local date or usable zone is available, it keeps the day in the supplied value.
  **Due as supplied** keeps the original time when present.
- Both follow pages up to the limit in the step. Check any note about more results before treating a list
  as complete. An AI step can still use the separate MCP setup for other operations.

Actions that save or get a file put it into a folder on your computer. The same file is not saved
twice, and another one with the same name gets a number.

What you should know:

- **Drafts first.** Where an app has drafts, an invoice stays one until you finish it there. The
  documentation of Billit has no draft: the invoice is in your books with its number, and only
  sending it is left to you. The step says so.
- **No payments.** No action takes, sends or plans a payment.
- **VAT is yours to choose.** A line without a rate is refused where the app wants one. Orchevia
  does not guess it. Some apps set it themselves, and then the step says so.
- **Billit** is here for ordinary invoices and contacts. These actions do not send through Peppol.
- **A customer can be there already.** Most apps take a second one with the same name. Let a step
  look with “Find” first.
- **Excel** needs a table (**Insert → Table**), not only cells. The file has to be in OneDrive.
  Adding a row, and all of **SharePoint**, needs an account of a company or a school.
- **WooCommerce** may send the customer an email when the status of an order changes.
- **Sage** names the United Kingdom, Ireland and Canada for this access.

## What later steps get

**One thing**, such as a new invoice or the only customer found, gives its values by name: number,
customer, total, link and others. Choose them under **Insert a result or input**.

**A list** is a table with named columns. Without more work it goes into

- a step that runs [for each item of a list](./execution.md#running-another-workflow-v110),
- **Work on a list**, to keep, sort or count,
- **Keep records in a table**, where the same invoice stays one row,
- **Send a message**, as **The result as a text to read**. A message step that you add after the
  app has it already.

A step reads up to 100 entries unless you ask for more, at most 1,000. Orchevia turns the pages of
the app itself. When there are more than you asked for, the result says so.

**What is missing in the list, if something is** (`note`) has that sentence, so that a message can
say it. It is empty when nothing is missing.

## Reminders for the invoices in your app

The template **Reminders for Unpaid Invoices** goes through your invoices and writes a friendly
reminder for each one that is late. In its setup, **Where are your invoices?** has **A table file**
and the eight apps above that list unpaid invoices: Odoo, Pennylane, Billit, Lexware Office, sevdesk,
Moneybird, Sage Accounting and Holded.

1. In **Templates**, search for `reminders` or for the name of your app, and choose the template.
2. Choose your app and then the connection. If there is none, connect it there. In a paired browser
   you choose a connection that is on the computer, and you connect new ones on the computer.
3. Choose **Create and set the start**, and fill in your words and how late an invoice has to be.

The new workflow is an ordinary one: change its steps as you like. It uses no AI. It only reads in
the app, saves the reminders in a file and shows them in your Inbox. **You send them yourself.**

- An invoice without a due date gets no reminder. It is under **What needs a look**.
- For an invoice that is paid in part, the reminder names the amount that is still open.
- A credit note, or an invoice with nothing to pay, gets no reminder. The result says how many were left
  out.
- An amount keeps its currency. Nothing is added up. An invoice from an app without a currency is
  under **What needs a look**.
- It reads up to 300 unpaid invoices. When the app has more, the result says so at the top.

What an app does not give is missing in the reminder:

| App                                      | What is different                                                                                                                                                   |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Odoo, Lexware Office, sevdesk and Holded | Their lists have no email address, so the reminder has only the name                                                                                                |
| Pennylane                                | An invoice in another currency than EUR needs a look, because the documentation does not say in which currency the open amount is. Names need a second right        |
| sevdesk                                  | It does not say what is still open: the reminder names the whole amount, and an invoice that is paid in part can be missing. Another currency than EUR needs a look |

## When something goes wrong

- **An answer gets lost.** Before a change, Orchevia writes a line under **Sent and changed**. When the app
  did its work but the answer never came, it does not simply try again. Depending on the app, it
  sends the same request with a mark that the app knows, looks for the new thing by a mark or by its
  exact content, or stops and asks you to look. It looks with the values of that try, also when the run
  goes on another day. It also asks when it could not read everything there, when the connection
  belongs to another company now, and when the app may not know the mark any more. Stripe, for
  example, keeps it for a day after its first use.
- **The app is busy.** Orchevia waits as long as the app asks, up to two minutes, and tries a few
  times. For apps that name a limit, it leaves time between requests.
- **The key has ended or lacks a right.** The step says which connection it is and where to change
  it.
- **A customer is not clear.** With two customers of the same name, nothing is written. The step lists
  them with their numbers, and you use the number of the right one. With more than 1,000 entries, a
  name is not enough either, because another one can have it.
- **A time that comes twice.** When the clock is set back, it shows one hour two times. The step then
  asks for the time with its offset, such as `2026-11-01 01:30:00-05:00`.
- **An unclear date or amount**, such as `03/04/2026` or `1.234`, is never guessed. The step says
  what it can mean.

With an [exact approval](./execution.md), you see the app, the connection, the company and every
field before anything is written.

## Not included

Left out because their access needs a registration of the program or a partner contract, or because
it was not checked against the documentation in time: Exact Online, Teamleader, Xero, QuickBooks,
Zoho Books, Yuki, Octopus, e-Boekhouden, Shopify, Axonaut, Sellsy, Factorial and Personio. For
them, use a [web step](./steps-without-ai.md#web-page-or-service) or an
[app (MCP)](./integrations.md).

These details were not clear from the documentation, so look at them first:

| App       | Not proven                                                                         |
| --------- | ---------------------------------------------------------------------------------- |
| Billit    | Whether a new invoice can stay a draft                                             |
| HubSpot   | How soon a new contact or deal is found. After a lost answer, the step may ask you |
| Moneybird | The exact filter for unpaid invoices                                               |
| Pennylane | The currency of the open amount of an invoice in another currency than EUR         |
| Pipedrive | Some names in the answer when you look for a person                                |
| Sage      | Regions besides the three above, and an address on your own computer as callback   |
| sevdesk   | The exact form of some answers and errors. The list has no invoices paid in part   |

## For contributors

`src/lib/business-apps.json` is the whole list: apps, sign-ins, fields, requests, pages, results and
how to find a thing again after a lost answer. Rust turns it into requests
(`crates/core/src/business.rs` and `business/`), and the interface reads the names, fields and helps
from the same file. An action is a setting of the `http` step
([appAction](./workflow-schema.md#app-actions-120)).

To add an action:

1. Read the current official documentation. Do not write anything from memory.
2. Prefer a draft or a plan to something final, and leave out payments.
3. Write the action. `again` says what happens after a lost answer: `key` (the app knows the request
   again), `find` (look for it), `same` (once more changes nothing) or `ask` (only the person can
   tell). Use `sure` with `find` only when what is not found is certainly not there.
   For a list whose rows have only the number of a customer, `also` names a hidden action that asks
   for all of them at once. In `results`, `invoiceDate|plusDays:timeToPay` works out a due day.
4. Add the answers of the stand-in in `crates/core/src/business/tests/`, with invented data. Tests
   never contact a real service.
5. Name what the documentation does not say, here and in the `note` or `careful` text of the action.
6. After a try with a real account, add `"tested": { "on": "2027-01-15", "account": "trial" }` to
   the action, or to the app when all its actions were tried. `on` is the day and `account` the kind
   of account. The line “Not tested with a real account yet” then goes away. Never add it for
   a stand-in.

`src/lib/app-words.json` holds the words that people use to look for an action, in five languages:
other names of an app, everyday words, words that say nothing, and products that have no ready
action. `src/lib/app-requests.test.ts` has requests of people with the action that must be among the
first three. Add a request there when somebody did not find an action.
