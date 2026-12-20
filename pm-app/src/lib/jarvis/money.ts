// Jarvis's money rule: dollar amounts are shown on screen, and only spoken out
// loud when the owner asked about money. This is enforced here, in code, on
// whatever Claude wrote for the spoken reply, so a slip can't read figures out
// in front of a client or crew.

const MONEY_WORDS =
  /\b(money|cost|costs|costing|spent|spend|spending|budget|budgets|price|prices|priced|pricing|dollar|dollars|bucks|paid|pay|payment|payments|owe|owed|owing|bill|bills|invoice|invoices|draw|draws|profit|margin|margins|over budget|under budget|how much|worth|amount|amounts|balance|retainage|bid|bids|estimate|estimates|\$\/sf|per square foot|per sf|loan|interest|cash)\b|\$/i;

/** Did the owner ask about money? Then Jarvis may say the figures. */
export function asksAboutMoney(question: string): boolean {
  return MONEY_WORDS.test(question);
}

// $1,234.56 / $1.2M / $950k / 1,234 dollars / 12 thousand dollars / $158.68 per square foot
const DOLLAR_FIGURE =
  /(?:-?\$\s?\d[\d,]*(?:\.\d+)?\s*(?:k|m|mm|million|thousand|billion|grand)?\b(?:\s*(?:per|a|\/)\s*(?:square\s*foot|sq\.?\s*ft|sf|foot))?)|(?:\b\d[\d,]*(?:\.\d+)?\s*(?:k|million|thousand|grand)?\s*(?:dollars|bucks)\b)/gi;

/**
 * The spoken reply with every dollar figure taken out, when the owner didn't ask
 * about money. Each figure becomes "an amount on screen", and repeats are tidied.
 */
export function speakableAnswer(spoken: string, question: string): string {
  if (asksAboutMoney(question)) return spoken;
  return spoken
    .replace(DOLLAR_FIGURE, "an amount on screen")
    .replace(/an amount on screen(?:\s*(?:,|and|to|or|-|–)\s*an amount on screen)+/gi, "amounts on screen");
}

/** True when the text still has a dollar figure in it. */
export function hasDollarFigure(text: string): boolean {
  DOLLAR_FIGURE.lastIndex = 0;
  const found = DOLLAR_FIGURE.test(text);
  DOLLAR_FIGURE.lastIndex = 0;
  return found;
}
