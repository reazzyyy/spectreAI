-- D-047: a confirmed deletion is eligible at requested_at.
-- Already purged rows keep the purge_after they were completed with.
-- Safe to run again: a second pass matches zero rows.

UPDATE "deletion_journal"
SET "purge_after" = "requested_at"
WHERE "purged_at" IS NULL
  AND "purge_after" <> "requested_at";
