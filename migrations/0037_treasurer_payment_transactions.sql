CREATE TABLE IF NOT EXISTS "treasurer_payment_transaction" (
  "id" text PRIMARY KEY NOT NULL,
  "transaction" jsonb NOT NULL,
  "created_at" timestamp NOT NULL DEFAULT now()
);
