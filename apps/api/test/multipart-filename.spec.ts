import { describe, expect, it } from "vitest";
import { decodeMultipartFilename } from "../src/documents/multipart-filename.js";

const statement = "Заявление на возврат переплаты физ.лиц (2).docx";

describe("decodeMultipartFilename", () => {
  it("repairs a UTF-8 name that multer read as latin1", () => {
    const asMulter = Buffer.from(statement, "utf8").toString("latin1");
    expect(asMulter).not.toBe(statement);
    expect(decodeMultipartFilename(asMulter)).toBe(statement);
  });

  it("leaves an already decoded name and an ascii name unchanged", () => {
    expect(decodeMultipartFilename(statement)).toBe(statement);
    expect(decodeMultipartFilename("note.txt")).toBe("note.txt");
  });
});
