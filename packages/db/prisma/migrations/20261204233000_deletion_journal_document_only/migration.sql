-- D-047 applies only to document journals.
-- A later object type keeps its own purge_after until a separate decision.
-- Safe to run again.

UPDATE "deletion_journal"
SET "purge_after" = "requested_at"
WHERE "purged_at" IS NULL
  AND "purge_after" <> "requested_at"
  AND "object_type" = 'document';
