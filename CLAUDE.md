@AGENTS.md

# Claude Code instructions

Read the shared guide above first. It covers roles, branches, validation and privacy for both tools. This file adds when Codex reviews.

## Independent Codex review

Use the Codex plugin to get a second, independent review. It saves usage when you match the review to the size of the change.

### When Codex reviews

| Change | Codex review |
|---|---|
| Major feature (new module, new screen flow, new integration, money or permission logic) | Twice: once on the plan before coding, once on the finished branch before the PR is ready |
| Architectural decision (data model, auth or roles, deployment, local/online mode, new dependency that shapes the app) | Once, on the proposal before building |
| Database change (migration, RLS policy, trigger, database function) | Once, on the finished change |
| Complex bug fix (several files, money, permissions, sync, concurrency or time zones, or the cause was hard to find) | Once, on the finished fix |
| Minor change (copy or wording, styling, a small single-file fix, docs, test-only changes, patch-level dependency bumps) | None. Run the normal checks only. |

If you're unsure whether a change is minor, treat it as minor only when it touches no migration, no auth or role check, and no money math.

### How to run it

- Keep the run read-only. Codex reviews and you write: never let Codex edit the branch you are working on.
- Plan stage: send Codex the goal, constraints, your proposed approach and the files involved, through the Codex rescue task in read-only mode. Ask for risks, a simpler alternative, and the tests that would prove it works.
- Finished stage: commit first, then run `/codex:adversarial-review --base claude/Rep` (or the PR's actual base), adding focus text for the risky parts.
- Give Codex the facts it needs. Do not give it your conclusions, so the review stays independent.

### Handling findings

- Check each finding against the code before acting. Fix the ones that are real.
- If you disagree with a finding, don't argue it out with Codex. Bring it to the owner in one short list: the finding, Codex's reasoning, your reasoning, and your recommendation.
- Report to the owner which findings were fixed, which were rejected and why, and what stayed unverified.

### Avoiding review loops

- One Codex pass per stage. Re-run it only if the fixes changed the design, touched a migration, auth or money logic, or added substantial new code. Then review just the new commits.
- Never run more than two passes on one stage. Anything still unresolved goes to the owner.
- Don't re-review for small follow-up fixes, renames, wording or test additions.
