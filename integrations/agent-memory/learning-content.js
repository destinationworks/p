export function safeLearning(content) {
  return typeof content === "string" && content === content.trim() && content.length >= 20 &&
    content.length <= 320 && /^[\p{L}\p{M}\p{N} ,.'’()!?_-]+$/u.test(content) &&
    !/\b(?:password|passphrase|token|credential|customer|api[ _-]?key|secret|bearer)\b|\d{6,}|\b[\p{L}\p{N}_-]{25,}\b/iu.test(content);
}
