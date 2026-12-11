# Agent catalog and plan attribution

Settings groups detected CLIs and saved profiles using the existing adapter and
preset catalogs. Detection and setup verification have separate states. Missing
executables leave saved profiles and workflow references in place.

The engine records a billing identity in the existing attempt metadata. Built-in
CLI plan keys are preserved. A preset uses its registered CLI key, including any
supported command alias. Other Custom CLIs use the profile ID and configured
executable together. Legacy Custom CLI attempts without identity contribute to
usage and reported API totals with no assigned plan. The plan key and last
known profile name stay in the local usage and run records. Reports copied or
saved from Runs, prompt variables, run memory and diagnostics use selected
fields and omit billing identity. The existing settings and attempt records
can hold this addition without a schema migration.

Native and mock analytics split monthly fees over attempts of the same billing
identity. Free/local is a user's billing choice. Pay-per-use estimates require a
CLI dollar report. The existing run limits and estimated spend guard use their
existing inputs.

To check the flow, start with a clean profile, create a CLI profile and check
setup. Open its plan from AI agents and save a billing mode. Remove the CLI from
the test environment, refresh detection and verify the profile remains
editable. Restore the CLI and refresh again. In Usage & costs, filter to a
preset and confirm that its plan receives only that preset's attempts.

The catalog shows setup actions and saved profile details in separate areas.
Usage & costs gives plan estimates and reported API value separate cards and
links directly to plan settings. Workflow drafts show the proposed steps on
first open, while refinements lead with the changes. Runs puts the full report
action at the top for both template-based and custom workflows.

For the 0.7.4 release, the Files gallery defaults to deliverables and makes
queue files and logs available through Show all files. The scanner caps outputs
and internal files separately. Workflows can write a requested log
or queue file in `outputs/` to make it visible by default.
