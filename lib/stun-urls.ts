/** Fixed-size automaton for the existing STUN list grammar: no regex backtracking. */
export function validStunUrls(value: string): boolean {
  const START = 1,
    PREFIX = 2,
    S = 4,
    ST = 8,
    STU = 16,
    STUN = 32,
    STUNS = 64;
  const HOST_START = 128,
    HOST = 256,
    PORT_START = 512,
    FIRST_DIGIT = 1024;
  const LAST_DIGIT = FIRST_DIGIT << 4,
    DIGITS = 31 * FIRST_DIGIT,
    SPACE = 32768;
  const complete = HOST | DIGITS | SPACE;
  const closure = (states: number) => {
    if (states & complete) states |= START;
    return states & START ? states | PREFIX : states;
  };
  let states = START;
  for (const char of value) {
    states = closure(states);
    const whitespace = /\s/u.test(char);
    const host = /^[A-Za-z0-9.-]$/.test(char);
    const digit = char >= "0" && char <= "9";
    let next = 0;
    if (states & PREFIX) {
      if (whitespace) next |= PREFIX;
      if (char === "s") next |= S;
    }
    if (states & S && char === "t") next |= ST;
    if (states & ST && char === "u") next |= STU;
    if (states & STU && char === "n") next |= STUN;
    if (states & STUN && char === "s") next |= STUNS;
    if (states & (STUN | STUNS) && char === ":") next |= HOST_START;
    if (states & (HOST_START | HOST) && host) next |= HOST;
    if (states & HOST && char === ":") next |= PORT_START;
    if (states & PORT_START && digit) next |= FIRST_DIGIT;
    if (digit) next |= (states & DIGITS & ~LAST_DIGIT) << 1;
    if (states & complete) {
      if (whitespace) next |= SPACE;
      if (char === ",") next |= START;
    }
    states = next;
    if (!states) return false;
  }
  return !!(closure(states) & START);
}
