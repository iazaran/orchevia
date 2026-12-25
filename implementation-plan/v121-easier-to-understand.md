# 1.2.1: easier to understand

People used 1.2.0 for a day and said what they did not understand. This release changes no format and
adds no page.

## What was decided

- **Help says its page.** `HelpMark` stands beside the title of every page, and the sidebar names the
  page in a second line. Both take the name from `PAGE_HELP` (`src/lib/page-help.ts`).
- **Assistants for the work of the person come first.** `assistantsFor` returns `null` when all of them
  should show: no work chosen, "something else", or a business of one's own. In that last case those
  that are made for another chosen kind of work still come first (`madeFor`). When none fits, the page
  says it and leads to a draft in one's own words, instead of a list that does not help.
- **An older computer is not an error.** A browser can run newer pages than the app on the computer.
  - The app answers a live question for an unknown command with "This action requires the desktop app."
    A command that it knows but does not answer live still gets the general refusal, so the page can
    ask again as a durable request.
  - The pages show one sentence, `OLDER_COMPUTER` in `src/lib/lookout.ts`. The website has the same
    sentence in its own code. `Notice` shows it calmly, and compares it in the language of the person.
- **Simple and Advanced** say once, after the switch, what changed. The list of all differences is in
  `docs/getting-started.md` and must follow every change of the two views.
- **Keys** names who uses a key also when that is an AI, so that nobody deletes one that is needed.

## A trap

A window must not close itself on the way of a press to a button inside it (`onClickCapture`). React
takes the button away before the press reaches it. Tests do not see this, because there all of it is
one piece of work. The button closes the window itself, and then does its work.

## Left for later

- Older apps (up to 1.2.0) still answer an unknown live question with the general refusal. The website
  asks once more as a durable request to learn the reason.
