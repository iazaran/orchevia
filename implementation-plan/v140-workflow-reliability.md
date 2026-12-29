# Workflow reliability and task lists in 1.4.0

A person who uses the same workflow each morning needs to know when it last worked,
how often it went wrong and which run to open. Home already reads the last 30 local
days from the computer. Use that reading on Home and in the full paired workspace.

## A first result

Use the same view switch in first setup, the optional wizard, the sidebar and
the phone menu. Keep the choice on this device. A new browser starts in Simple
even when the computer has past runs. Changing a role changes suggestions only.
Offer the invoice example before any setup. Reading it does not finish setup,
save a run or create a workflow. Use the existing template editor on request.

In Simple, offer editable everyday tasks before extra tools and keep the draft
on a view change. Keep live work, errors and decisions visible in both views.
Verify the paired browser at view-only access and exercise both views in the
native walkthrough.

## What counts

- Use the start of each saved top-level run, in local time. Include today and either
  the six or the 29 days before it. Exclude future starts, rehearsals, dry runs and
  private tests. A run that starts other runs counts once. Retries of a step stay in
  that run. A new recovery run counts separately.
- Keep the final status from the engine. A streak counts failures until the first
  success in newest-start order. Running, waiting and cancelled runs change neither
  the streak nor the rate. Show both counts even for a single outcome.
- Measure elapsed time from start to end for successes and failures when both times
  are usable. Include waits. Show the median and how many of those runs had times.
  Rank by streak, then failures, then number of finished runs.
- A missing or invalid start cannot be put in a window. When the start is known
  but the practice flags or the outcome cannot be read, count the omission. A
  failed history request leaves recent figures and a retry. Only a current reading
  can be saved. Read again before saving in case another device removed an old run.
  The CSV includes the number of omissions across the window on each
  row. The row numbers are temporary and match the order shown on screen.
- Count shared summaries separately. The small website overview sees only what the
  computer shares and can include practice runs. A pause has no final run time.

## What stays local

Only the existing history request gains optional fields. The failure link is for a
real failed run whose details the installed version can read. The separate feed for shared summaries keeps its existing opaque
identifiers. Save on the device making the report, with no names, run identifiers,
inputs, outputs or step details in the file. No new service, polling or storage.

Todoist and Asana use the business app catalogue, the existing credential store
and paged GET requests. A personal token can do more than these actions. The two
CLI profiles use Custom CLI. The three MCP setups use the existing bridge to
third-party documentation services. Nothing connects when an entry is added to
the catalogue.

## Two runs starting together

The Windows test reproduced a failed write of a Git object during two simultaneous
fetches. When a run starts from the newest state on the server, give one fetch at
a time to each Git object directory in this process. Linked worktrees share that
directory. Ask the server after waiting and let a cancelled run leave the queue.
If the object directory is unknown, run that fetch alone. Keep the same four-run
test and cover separate repositories too.

## Updating and going back

- There is no database or workflow schema change. The report writes no run data.
  Older web pages ignore the extra fields. Older desktops can supply the usual
  history but cannot provide links to failures or report unreadable entries.
- To use the new business actions, update the computer too. Leave workflows using
  those actions stopped when going back to an older version. Keep a backup before
  changing versions. Existing workflows and MCP entries need no conversion.
- Check the Home report against a known failure and a practice run. Change the
  period and download the file. Check a disconnected browser, a read error and a
  report with no usable rows. Test both connectors with local HTTP responses
  including pagination, a refused token and rate limiting. A real account check
  is separate from the automated tests.
