/** Client preflight for D-010. The API checks type and size again. */
export const DOCUMENT_UPLOAD_MAX_FILES = 10;
export const DOCUMENT_UPLOAD_MAX_BYTES = 25 * 1024 * 1024;

const ALLOWED_EXTENSIONS = new Set([".pdf", ".docx", ".txt"]);

export function documentFileExtension(name: string): string {
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf(".");
  return dot >= 0 ? lower.slice(dot) : "";
}

/**
 * Why this file cannot be uploaded, or null when the client preflight passes.
 * Does not replace the server check.
 */
export function documentUploadIssue(file: {
  name: string;
  size: number;
}): string | null {
  if (!ALLOWED_EXTENSIONS.has(documentFileExtension(file.name))) {
    return "Допустимы только PDF, DOCX и TXT";
  }
  if (file.size <= 0) {
    return "Пустой файл";
  }
  if (file.size > DOCUMENT_UPLOAD_MAX_BYTES) {
    return "Каждый файл не больше 25 МБ";
  }
  return null;
}
