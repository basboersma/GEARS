CREATE TABLE IF NOT EXISTS "treasurer_payment_reconciliation" (
  "user_id" text PRIMARY KEY NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "filename" text NOT NULL,
  "transactions" jsonb NOT NULL,
  "matches" jsonb NOT NULL,
  "updated_at" timestamp NOT NULL DEFAULT now()
);
