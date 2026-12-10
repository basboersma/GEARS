import { and, eq, inArray } from "drizzle-orm";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { db } from "@/db/drizzle";
import { member, treasurerPaymentTransaction } from "@/db/schema";
import { auth } from "@/lib/auth";
import { importPaymentCsvToDrive } from "@/lib/google-drive";
import {
  type ParsedPaymentCsv,
  parsePaymentCsv,
} from "@/lib/treasurer-payments";

const MAX_FILE_SIZE = 10 * 1024 * 1024;

export async function POST(request: Request) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const membershipRows = await db
    .select({ role: member.role })
    .from(member)
    .where(
      and(
        eq(member.userId, session.user.id),
        inArray(member.role, ["admin", "board", "treasurer"])
      )
    );
  if (membershipRows.length === 0) {
    return NextResponse.json(
      { error: "Treasurer access is required" },
      { status: 403 }
    );
  }

  const formData = await request.formData();
  const file = formData.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json(
      { error: "A CSV payment file is required." },
      { status: 400 }
    );
  }
  if (!file.name.toLowerCase().endsWith(".csv")) {
    return NextResponse.json(
      { error: "A CSV payment file is required." },
      { status: 400 }
    );
  }
  if (file.size === 0 || file.size > MAX_FILE_SIZE) {
    return NextResponse.json(
      { error: "The CSV file must be between 1 byte and 10 MB." },
      { status: 400 }
    );
  }

  let parsed: ParsedPaymentCsv;
  try {
    parsed = await parsePaymentCsv(await file.text());
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Could not read payment CSV.",
      },
      { status: 400 }
    );
  }
  if (parsed.transactions.length === 0) {
    return NextResponse.json(
      { error: "No payment rows were found in this CSV." },
      { status: 400 }
    );
  }
  if (parsed.transactions.length > 5000) {
    return NextResponse.json(
      { error: "A payment CSV cannot contain more than 5,000 transactions." },
      { status: 413 }
    );
  }

  const driveResult = await importPaymentCsvToDrive({
    file,
    transactions: parsed.transactions,
  });
  if (!driveResult.success) {
    return NextResponse.json({ error: driveResult.error }, { status: 502 });
  }

  try {
    await db
      .insert(treasurerPaymentTransaction)
      .values(
        parsed.transactions.map((transaction) => ({
          id: transaction.id,
          transaction,
        }))
      )
      .onConflictDoNothing();
  } catch (error) {
    console.error("Failed to persist imported treasurer transactions", error);
    return NextResponse.json(
      {
        error:
          "The CSV was uploaded to Drive, but its transactions could not be saved to the database.",
      },
      { status: 500 }
    );
  }

  return NextResponse.json({
    transactions: parsed.transactions,
    newTransactionIds: driveResult.newTransactionIds,
    masterAddedCount: driveResult.masterAddedCount,
    uploadedFileUrl: driveResult.uploadedFileUrl,
  });
}
