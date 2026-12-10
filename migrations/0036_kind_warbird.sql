CREATE TABLE "treasurer_payment_reconciliation" (
	"user_id" text PRIMARY KEY NOT NULL,
	"filename" text NOT NULL,
	"transactions" jsonb NOT NULL,
	"matches" jsonb NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "treasurer_payment_reconciliation" ADD CONSTRAINT "treasurer_payment_reconciliation_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;