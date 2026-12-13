/**
 * Removes a final `(...)` group that holds no `)`, together with any whitespace after it: the same result
 * as `text.replace(/\([^)]*\)\s*$/, "")` without that regex's quadratic backtracking over runs of `(`.
 */
export function stripTrailingParenthetical(text: string): string {
  const trimmed = text.trimEnd();
  if (!trimmed.endsWith(")")) return text;
  const close = trimmed.length - 1;
  const previousClose = close > 0 ? trimmed.lastIndexOf(")", close - 1) : -1;
  const open = trimmed.indexOf("(", previousClose + 1);
  return open === -1 ? text : text.slice(0, open);
}
