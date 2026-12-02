import { z } from "zod";
import {
  DOCUMENT_UPLOAD_MAX_FILES,
  documentUploadIssue,
} from "@/entities/document";

/** Client-side preflight for DOC-02/04/05 thin (server re-validates magic bytes). */
export const uploadDocumentSchema = z.object({
  workspaceId: z.string().uuid("Выберите проект"),
  files: z
    .custom<FileList | File[]>((value) => {
      if (!value) return false;
      const list = Array.from(value as FileList | File[]);
      return list.length > 0;
    }, "Выберите хотя бы один файл")
    .refine(
      (value) =>
        Array.from(value as FileList | File[]).length <= DOCUMENT_UPLOAD_MAX_FILES,
      { message: `Не больше ${DOCUMENT_UPLOAD_MAX_FILES} файлов за раз` },
    )
    .refine(
      (value) =>
        Array.from(value as FileList | File[]).every(
          (file) => documentUploadIssue(file) === null,
        ),
      {
        message: "Допустимы только PDF, DOCX и TXT, каждый не больше 25 МБ",
      },
    ),
});

export type UploadDocumentFormValues = z.infer<typeof uploadDocumentSchema>;
