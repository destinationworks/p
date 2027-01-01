// Both the local Stop handler and the gateway check the same proposed sentence.
// Reject common sensitive forms even inside snake_case and non-ASCII text.
const confidential = /^(?:passwords?|passphrases?|tokens?|credentials?|customers?|apikeys?|secrets?|bearer|appointments?|patients?|medical|passport|ssn|salary|payroll|emails?|phones?|telephone|birthdays?)$/u;
const sensitiveStem = /^(?:парол|токен|секрет|заказчик|замовник|пациент|пацієнт|паспорт|телефон|зарплат|диагноз|діагноз)/u;

export function safeLearning(content) {
  if (typeof content !== "string" || content !== content.trim() || content.length < 20 || content.length > 320 ||
    !/^[\p{L}\p{M}\p{N} ,.'’()!?_-]+$/u.test(content)) return false;
  const normalized = content.normalize("NFKC").toLowerCase();
  if (/[\p{L}\p{M}\p{N}_-]{25,}|\p{N}(?:[^\p{L}\p{N}]*\p{N}){5}/u.test(normalized)) return false;
  const words = normalized.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return words.length > 0 && !words.some((word, i) => confidential.test(word) || sensitiveStem.test(word) ||
    (word === "api" && (words[i + 1] === "key" || words[i + 1] === "keys")));
}
