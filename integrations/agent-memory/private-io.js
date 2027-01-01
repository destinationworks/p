import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

export function readPrivateFile(file, maxBytes, privateDirectory = false) {
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  if (privateDirectory) {
    const dir = lstatSync(dirname(file));
    if (!dir.isDirectory() || dir.mode & 0o077 || (uid !== undefined && dir.uid !== uid)) {
      throw new Error("Unsafe Agent Memory configuration directory");
    }
  }
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.mode & 0o077 || (uid !== undefined && stat.uid !== uid) ||
      stat.size < 1 || stat.size > maxBytes) throw new Error("Unsafe Agent Memory configuration file");
    const body = readFileSync(fd, "utf8");
    if (Buffer.byteLength(body) > maxBytes) throw new Error("Agent Memory input is too large");
    return body;
  } finally {
    closeSync(fd);
  }
}

export async function readStream(stream, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > maxBytes) throw new Error("Agent Memory input is too large");
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString("utf8");
}
