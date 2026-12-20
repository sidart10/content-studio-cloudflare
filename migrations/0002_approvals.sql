-- The approval ledger's Studio half (#40). Append-only: one row per thing the creator did with an approval in the app.
--   add      a new approval entry (a tap: Post now, Schedule, Approve this week's posts), body = the whole entry
--   revoke   the creator withdrew an entry ("Withdraw" on the monthly still-OK card), body = {reason}
--   confirm  the creator kept a standing entry ("Still OK" on that card), body = {}
-- Only the creator's Access sign-in writes here (POST /api/approvals); service tokens read it (GET /api/approvals) and the
-- Mac copies it into the git ledger (workspace/2-Areas/content-creation/ledgers/approvals.jsonl) hourly and nightly.
-- tap: the app's id for the press, so a retried or double tap is stored once.
CREATE TABLE approvals (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  tap TEXT NOT NULL UNIQUE,
  op TEXT NOT NULL CHECK (op IN ('add', 'revoke', 'confirm')),
  entry_id TEXT NOT NULL,
  body TEXT NOT NULL,
  email TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX approvals_entry ON approvals (entry_id);
