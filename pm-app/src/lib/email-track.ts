// Words for "Waiting on" items that are email threads. No server code in here,
// so the browser can use it too.

/** Whose move it is on a tracked email thread. */
export type EmailState = "answer" | "promised" | "their_turn";

/** The tag a tracked email carries on the list. */
export const EMAIL_TAG: Record<EmailState, string> = {
  answer: "Email to answer",
  promised: "You said you'd get back to them",
  their_turn: "Email, their turn",
};

/** The tag on any item's line: an email's own tag, or plain "Waiting on". */
export const waitTag = (state: EmailState | null | undefined) => (state ? EMAIL_TAG[state] : "Waiting on");
