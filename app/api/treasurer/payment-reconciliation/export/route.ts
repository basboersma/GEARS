import { and, eq, inArray } from "drizzle-orm";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db/drizzle";
import { member, treasurerPaymentReconciliation } from "@/db/schema";
import { auth } from "@/lib/auth";
import { exportTreasurerBalanceToDrive } from "@/lib/google-drive";

const rowSchema = z.object({
  date: z.string().max(100),
  counterparty: z.string().max(500),
  amount: z.number().finite(),
  description: z.string().max(2000),
  reference: z.string().max(500),
  items: z.array(
    z.object({
      title: z.string().max(500),
      department: z.string().max(255),
      amount: z.number().finite(),
    })
  ),
  attachmentLinks: z.array(
    z.object({ label: z.string().max(500), url: z.string().url() })
  ),
});

const exportSchema = z.object({
  title: z.string().trim().min(1).max(255),
  transactionIds: z.array(z.string().min(1).max(500)).min(1).max(5000),
  committees: z
    .array(
      z.object({
        id: z.string().min(1).max(500),
        name: z.string().max(255),
        departments: z.array(
          z.object({
            name: z.string().max(255),
            rows: z.array(rowSchema).max(5000),
          })
        ),
      })
    )
    .min(1)
    .max(100),
});

export async function POST(request: Request) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const memberships = await db
    .select({
      organizationId: member.organizationId,
      role: member.role,
    })
    .from(member)
    .where(
      and(
        eq(member.userId, session.user.id),
        inArray(member.role, ["admin", "board", "treasurer"])
      )
    );
  if (!memberships.length) {
    return NextResponse.json(
      { error: "Treasurer access is required" },
      { status: 403 }
    );
  }
  const payload = await request.json().catch(() => null);
  const parsed = exportSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid balance export data" },
      { status: 400 }
    );
  }
  const hasGlobalAccess = memberships.some(
    ({ role }) => role === "admin" || role === "board"
  );
  const allowedOrganizationIds = new Set(
    memberships.map(({ organizationId }) => organizationId)
  );
  if (
    !hasGlobalAccess &&
    parsed.data.committees.some(
      ({ id }) => id !== "__unassigned__" && !allowedOrganizationIds.has(id)
    )
  ) {
    return NextResponse.json(
      { error: "You cannot export balances for an unavailable committee." },
      { status: 403 }
    );
  }

  const [saved] = await db
    .select({ transactions: treasurerPaymentReconciliation.transactions })
    .from(treasurerPaymentReconciliation)
    .where(eq(treasurerPaymentReconciliation.userId, session.user.id))
    .limit(1);
  const savedTransactionIds = new Set(
    (saved?.transactions ?? []).map(({ id }) => id)
  );
  if (parsed.data.transactionIds.some((id) => !savedTransactionIds.has(id))) {
    return NextResponse.json(
      {
        error: "The export includes transactions not in your saved statement.",
      },
      { status: 409 }
    );
  }

  const result = await exportTreasurerBalanceToDrive(parsed.data);
  if (!result.success) {
    return NextResponse.json({ error: result.error }, { status: 502 });
  }
  return NextResponse.json({ file: result.file });
}
