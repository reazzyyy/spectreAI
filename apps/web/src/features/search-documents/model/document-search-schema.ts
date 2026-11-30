import { z } from "zod";

/**
 * Same bounds as GET /workspaces/:id/search: 1…512 characters, no NUL.
 * Blank space is not a query. The server repeats the check.
 */
export const documentSearchSchema = z.object({
  q: z.string().superRefine((value, ctx) => {
    if (value.includes("\0") || value.trim().length === 0) {
      ctx.addIssue({ code: "custom", message: "Введите запрос" });
      return;
    }
    if (value.length > 512) {
      ctx.addIssue({ code: "custom", message: "Не длиннее 512 символов" });
    }
  }),
});

export type DocumentSearchFormValues = z.infer<typeof documentSearchSchema>;
