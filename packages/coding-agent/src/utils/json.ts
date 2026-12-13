/** A replacement for the non-string token starting at an index, or undefined when none starts there. */
type TokenReplacement = { text: string; end: number } | undefined;

/** Strip `//` line comments and trailing commas from JSON, leaving string literals untouched. */
export function stripJsonComments(input: string): string {
  const withoutComments = replaceOutsideStringLiterals(input, (text, index) => {
    if (!text.startsWith("//", index)) return undefined;
    const lineEnd = text.indexOf("\n", index);
    return { text: "", end: lineEnd === -1 ? text.length : lineEnd };
  });
  return replaceOutsideStringLiterals(withoutComments, (text, index) => {
    if (text[index] !== ",") return undefined;
    let next = index + 1;
    while (next < text.length && /\s/.test(text[next])) next++;
    if (text[next] !== "}" && text[next] !== "]") return undefined;
    return { text: text.slice(index + 1, next + 1), end: next + 1 };
  });
}

/**
 * Applies `replaceToken` left to right outside complete `"(?:\\.|[^"\\])*"` string literals, exactly like a
 * global `/"(?:\\.|[^"\\])*"|<token>/g` replacement but in linear time: an unterminated quote stays ordinary
 * text, and quotes inside its failed scan are known to fail at the same stop, so they are not rescanned.
 */
function replaceOutsideStringLiterals(
  input: string,
  replaceToken: (text: string, index: number) => TokenReplacement,
): string {
  let output = "";
  let copiedUntil = 0;
  let unterminatedUntil = -1;
  let index = 0;
  while (index < input.length) {
    if (input[index] === '"') {
      if (index > unterminatedUntil) {
        const scan = scanStringLiteral(input, index);
        if (scan.terminated) {
          index = scan.end;
          continue;
        }
        unterminatedUntil = scan.end;
      }
      index++;
      continue;
    }
    const replacement = replaceToken(input, index);
    if (replacement === undefined) {
      index++;
      continue;
    }
    output += input.slice(copiedUntil, index) + replacement.text;
    index = replacement.end;
    copiedUntil = index;
  }
  return output + input.slice(copiedUntil);
}

/** Scans the literal opened at `start`: `end` follows the closing quote, or marks where the scan stopped. */
function scanStringLiteral(input: string, start: number): { terminated: boolean; end: number } {
  let index = start + 1;
  while (index < input.length) {
    const char = input[index];
    if (char === '"') return { terminated: true, end: index + 1 };
    if (char !== "\\") {
      index++;
      continue;
    }
    // `\\.` cannot consume a line terminator, so such an escape (or a final backslash) ends the scan.
    if (index + 1 >= input.length || /[\n\r\u2028\u2029]/.test(input[index + 1])) break;
    index += 2;
  }
  return { terminated: false, end: index };
}
