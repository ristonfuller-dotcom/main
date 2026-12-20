// Jarvis's money rule: dollar amounts are shown on screen, and only spoken out
// loud when the owner asked about money. This is enforced here, in code, on
// whatever Claude wrote for the spoken reply, so a slip can't read figures out
// in front of a client or crew.

// Clear money words only. Ambiguous ones ("how much", "bill", "draw", "balance") are left
// out on purpose: "How much concrete is left?" or "Is Bill on site?" must not unlock figures.
const MONEY_WORDS =
  /\b(money|costs?|costing|budgets?|prices?|priced|pricing|dollars?|bucks|paid|payments?|owe|owed|owing|bills|invoices?|draws|profits?|margins?|retainage|over budget|under budget|how much (?:did|does|do|is|was|will|has|have|are|were)\b[^?.!]*\b(?:cost|pay|paid|owe|charge)\w*|per square foot|per sf|cash)\b|\$/i;
// "Spend" is money unless it's about time ("How much time did we spend on framing?").
const SPEND = /\bspen(?:d|t|ding)\b/i;
const TIME = /\b(?:time|hours?|days?|weeks?|months?|minutes?|long)\b/i;
// "Don't say the numbers", "no dollar amounts": the owner asked Jarvis not to.
const NO_MONEY = /\b(?:don't|dont|do not|never|no|without)\b[^.?!]{0,30}\b(?:say|read|speak|tell|dollar|amount|number|figure|money)/i;

/** Curly apostrophes and quotes from phones and speech-to-text, made plain. */
const plain = (s: string) => s.replace(/[\u2018\u2019\u02bc]/g, "'");

/** Did the owner clearly ask about money (and not ask Jarvis to keep it quiet)? Then Jarvis may say the figures. */
export function asksAboutMoney(question: string): boolean {
  const q = plain(question);
  if (NO_MONEY.test(q)) return false;
  return MONEY_WORDS.test(q) || (SPEND.test(q) && !TIME.test(q));
}

// $1,234.56 / $1.2M / $950k / 1,234 dollars / 12 thousand dollars / $158.68 per square foot
const DOLLAR_FIGURE =
  /(?:-?\$\s?\d[\d,]*(?:\.\d+)?\s*(?:k|m|mm|million|thousand|billion|grand)?\b(?:\s*(?:per|a|\/)\s*(?:square\s*foot|sq\.?\s*ft|sf|foot))?)|(?:\b\d[\d,]*(?:\.\d+)?\s*(?:k|million|thousand|grand)?\s*(?:dollars|bucks)\b)/gi;

// A sentence that pairs a number with any of these is about money, even without a "$"
// ("it came in at 2.9 million", "about 184 a square foot", "twelve thousand over budget").
const MONEY_CONTEXT =
  /\$|dollar|bucks|\bgrand\b|million|billion|budget|cost|spent|spend|price|paid|\bpay|owe|invoice|\bbill|\bdraw|profit|margin|square foot|per sf|\bloan|interest|retainage|balance|amount|\bbids?\b|\bquoted?s?\b|estimate|contract|change order|allowance|came in at|\bworth\b|\bcharge|\busd\b|cents?\b|\d\s?(?:k|m)\b/i;
const NUMBERISH =
  /\d|\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|grand|half)\b/i;
// A big number with no unit after it ("twelve thousand", "12,500") is treated as money when
// money wasn't asked about. "4,000 square feet" or "12,000 gallons" keep their unit and stay.
const BARE_BIG_NUMBER =
  /(?:\b(?:thousand|million|billion|grand)\b|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d{5,}(?:\.\d+)?\b)(?!\s*(?:square|sq\b|sf\b|feet|foot|ft\b|units?\b|gallons?|yards?|cubic|pounds?|lbs?\b|tons?\b|hours?|days?|weeks?|minutes?|people|items?|loads?|psi\b|miles?|board|sheets?|pieces?|bricks?|blocks?))/i;
export const ON_SCREEN = "The numbers are on screen.";

/**
 * The spoken reply with money taken out, when the owner didn't ask about money:
 * every sentence with a dollar figure, or a number next to money words, is dropped
 * and Jarvis says the numbers are on screen instead.
 */
export function speakableAnswer(spoken: string, question: string): string {
  if (asksAboutMoney(question)) return spoken;
  const sentences = plain(spoken).split(/(?<=[.!?])\s+/).filter(Boolean);
  const kept = sentences.filter((s) => !hasDollarFigure(s) && !BARE_BIG_NUMBER.test(s) && !(MONEY_CONTEXT.test(s) && NUMBERISH.test(s)));
  if (kept.length === sentences.length) return spoken;
  return [...kept, ON_SCREEN].join(" ");
}

/** True when the text still has a dollar figure in it. */
export function hasDollarFigure(text: string): boolean {
  DOLLAR_FIGURE.lastIndex = 0;
  const found = DOLLAR_FIGURE.test(text);
  DOLLAR_FIGURE.lastIndex = 0;
  return found;
}
