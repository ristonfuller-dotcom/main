# Job Manager shared development guide

Claude Code and Codex use this file. The app lives in pm-app. Check the actual GitHub default branch before branching. At setup it was claude/Rep.

## Working together

- Default roles are Claude Code for implementation and Codex for independent review. The owner can reverse these. Give each change one writer. Review the proposed commit without editing the writer's branch.
- For a design decision, give both tools the same goal and constraints. Each proposes one approach, a tradeoff and a test before reading the other proposal. Compare proposals in the PR. Record the chosen approach and unresolved questions. Keep routine fixes lightweight.
- Use a clean feature branch or separate worktree. Preserve uncommitted work. Avoid unrelated changes, auto-merge and deployment without the owner's direction.
- Use the PR as the handoff. Include the user-visible result, files affected, validation actually run, gaps and one question for the reviewer. When reviewing, identify the exact commit. The writer addresses findings or explains disagreements. Recheck the new head.
- This repository is public. Use synthetic examples. Keep customer records, invoices, private audio, credentials and environment files out of commits and PRs.

## Validation

Run relevant checks from pm-app. Use npm run typecheck, npm test and npm run lint for app changes. Use npm run build for build-sensitive changes. For database or smoke tests, read the scripts and use isolated test services. Report skipped checks. For documentation-only changes, verify paths and run git diff --check on the proposed changes.

## Code Review Rules

- Prioritize concrete regressions. Give file, trigger, impact and a minimal test. Separate optional product ideas from defects. State when nothing material was found and what remains untested.
- Check staff and owner permissions, project boundaries, server-side authorization and Supabase policies. Never trust client-supplied role or project membership.
- For JARVIS, verify Alaska time, duplicate playback, browser autoplay failure, mute and replay. Jarvis speaks figures, dollar amounts included: the owner's decision (Dec 19, 2026). Check that spoken statements, figures included, have a data source.
- For mutations, check retries, duplicate actions and required user confirmation. Keep meeting capture opt-in.
