/**
 * Multer/busboy reads the multipart filename as latin1.
 * Browsers send UTF-8, so a Russian name arrives as `Ð...`.
 * Recode only when those bytes are valid UTF-8. A name that is already
 * Unicode, or that is not valid UTF-8, stays as stored.
 */
export function decodeMultipartFilename(name: string): string {
  if ([...name].some((char) => char.charCodeAt(0) > 255)) {
    return name;
  }
  const bytes = Buffer.from(name, "latin1");
  const decoded = bytes.toString("utf8");
  if (decoded.includes("\uFFFD")) {
    return name;
  }
  if (!Buffer.from(decoded, "utf8").equals(bytes)) {
    return name;
  }
  return decoded;
}
