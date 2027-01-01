# Share a workflow that shows that it works

Give a workflow to somebody else as one file. They read what it does, try it on made-up examples
on their own computer, and see whether it gives the same result as on yours. Only after that they
connect their own AI, apps and folders. Starting it, or letting it repeat, is one more step.

Nothing is uploaded. You send the file in the way you like, for example with a mail.

## Make the file

Open the workflow, choose **More → Examples and tests**, and then **Share with examples**.

1. **Examples that go along.** Only examples that you called made up can go. For the others there are
   two ways:
   - **Make one up from it** copies the example. Orchevia looks for names, mail addresses, phone
     numbers, amounts and folders, and suggests another value for each. Add the words that it
     missed, read the whole text, and say that nothing in it is about a real person. The real
     example stays as it is.
   - **It is made up** is for an example whose values you invented yourself. Orchevia asks before it
     believes you.
2. **Your words about it.** What it is good for, and if you want your name and a licence. Orchevia
   never fills in your name.
3. **Test it and look for private details.** Orchevia tries the examples in the way that the other
   person will: without your AIs, apps, keys and files. Then it lists what looks private in the file,
   with the place where it stands.
   - A key, a password or a token stops the file. Take it out of the workflow first and use a
     [saved key](./steps-without-ai.md#keys).
   - For everything else, choose whether another word takes its place or you keep it.
4. Read **What is in the file**, then **Save the file…**. The name ends with `.orchevia.json`.

When an example is **Not tested** here, a step or its AI changed after the answer was saved. Test it
under **More → Examples and tests** first, and then make the file.

Without an example the file still works, and Orchevia says plainly that it proves nothing.

### What never goes into the file

- keys, passwords and tokens, and the names of accounts and of connections to apps
- which AI you use and what you allow it to do. The file names only the role, such as Reviewer
- examples that you did not call made up
- earlier runs, their numbers and files, and the [memory](./run-memory.md)
- approvals that go on by themselves, schedules and watchers
- the name of your home folder

Rules look for private details, and rules miss things: a nickname, the name of a customer in a
sentence, a rare form of address. Read the whole file before you give it away.

## Open a file from somebody else

Choose **Workflows → More → Import / Export** and pick the file. The page only shows it. Nothing
runs, connects, gets loaded from the internet or is saved.

- **What it does**: its steps in order, and the words of the author.
- **What it can touch**: Orchevia reads this from the steps, on your computer. When the author's list
  says something else, you see each difference.
- **What it needs here**: AIs, apps, services, folders, programs, and keys by their name.
- **What the author says about the tests**: when, with which version, on which system, how many
  examples gave the expected result, and how each step was tested.

The last part is what the author's computer wrote. It is not a signature, and anybody can change a
file. So try it yourself. There are three steps, and you can stop after each one:

1. **Try it on its examples.** It works with the made-up values and the saved answers in the file. It
   asks no AI, opens no page, reads none of your files, sends nothing and saves nothing. You see
   whether the result is the same as at the author. An example that could not be tested to the end
   never counts as the same, and neither does an answer that breaks a
   [check](./execution.md#turn-a-correction-into-a-check-v120) of the workflow.
2. **Connect your own things.** First it becomes one of your workflows, with nothing on and nothing
   chosen. Then choose an AI for each role, and open the steps that need an app, a folder or a key of
   yours.
3. **Run it or let it repeat.** This is the usual start, with its [checks](./execution.md#check-before-running-v120)
   and your permissions. Approvals ask you like in any other workflow.

You can close the page after step 1 and come back later: **More → What its file says** opens it
again. The examples are under **More → Examples and tests**, so you also see what your own changes do
to the results.

Treat a workflow from somebody else like a program from somebody else. **What it can touch** says what
its steps can do, but Orchevia does not lock them in. See [security](./security.md#boundaries).

## Another computer, another system

The result of an example does not depend on the computer. An example keeps the day it was made for,
in place of today. Line ends, the signs in a path and the home folder count as the same.

Some steps cannot work everywhere, for example a PowerShell script on a Mac. The file says for which
systems it is, and the page names each step that does not fit yours before you try it.

## How each step was tested

| It says                                       | Meaning                                                      |
| --------------------------------------------- | ------------------------------------------------------------ |
| Worked out again                              | The step did its work on the values of the example           |
| Took the saved answer                         | An answer from an earlier run, for example of an AI          |
| Took an answer that was asked anew for a test | A test asked the AI again, after that run                    |
| Went on without waiting or asking             | An approval or a pause. The test does not wait               |
| Only shown, nothing was sent or changed       | Compared with what the example says that it sends or changes |
| Not tested                                    | With the reason. This never counts as a good result          |

So a good result means that the steps fit together and that the same answers lead to the same
result. It does not mean that your AI writes the same text.

## Limits

- One file holds one workflow. A workflow that starts another one, or that reads the history of your
  repositories for Motif, cannot go this way.
- Up to 50 examples and 5 MB.
- A step that keeps only new items starts with an empty list, so its first run can find many.
- After you choose your own AI, the examples in **Examples and tests** are **Not tested** until you let it
  answer them once with **Ask the AI**. Its answer can be another one than at the author.
- A step that sends an [e-invoice](./e-invoices.md) from a file is always **Not tested**, because that
  file stays with its author. So is an app step that first looks up a name, for example a customer, when
  the file has no saved answer for it.
- After you choose your own service for messages, or your own connection to an app, its name can show up
  once as a difference in **Examples and tests**. **The new one is right** settles it.
- In a [paired browser](./connected-workspace.md#choose-what-a-browser-may-do) this needs **Full
  control**. **What its file says** is only on the computer itself.

## The file for developers

The file is an Advanced JSON workflow with one more part, `routine`. An Orchevia before 1.2.0 does not
know that part and opens the plain workflow, without the examples. The parts are described in
[workflow schema](./workflow-schema.md#a-workflow-with-examples-v120).
