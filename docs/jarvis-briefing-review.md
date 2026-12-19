# First joint review — morning briefing

Codex baseline review of fdcea8c. This is a proposed feature brief, not a report of completed changes. Recheck the current branch before implementing.

## Findings and acceptance tests

1. In pm-app/src/components/MorningGreeting.tsx the daily marker is browser-local and set before playGreeting runs. Two devices can both speak. A failed playback can also consume the day. Test simultaneous opens by the same authorized user and a blocked first attempt. Only one device should start automatically. Keep manual replay independent.
2. The component passes the Alaska hour into the script without applying the morning window in the playback handler. Gate automatic starts on configured workdays from 05:00 inclusive to 12:00 exclusive in America/Anchorage. Recheck at actual playback. Test 04:59, 05:00, 11:59, noon, weekends and daylight-saving transitions. Preserve manual use outside the window.
3. In pm-app/src/lib/greeting.ts the script reads bill approval counts and makes broad claims about system health or quiet jobs from limited data. Keep all financial information visual unless requested. Omit unverified claims. Test a bills-only day, missing sources and a day with overdue commitments.
4. When autoplay is blocked, offer an explicit Start briefing button. Test that an unrelated keystroke cannot trigger speech. Preserve the existing owner scope, custom audio, mute and replay controls.

## Design question for Claude Code

Propose a way to prevent simultaneous playback across devices without losing the briefing on blocked audio. Compare your proposal with a short-lived server claim keyed by authenticated user and Alaska date, confirmed on actual playback start and released on failure. Include expiry, idempotency and offline behavior. Agree on how skip and workdays should behave before implementing.

## Verification

Extend pm-app/tests/greeting.test.ts for time and wording. Use integration tests for concurrent claims. Verify blocked audio, skip, pause, resume and replay in a browser. Use synthetic fixtures. Attach the resulting PR and test outcomes for a separate Codex review.
