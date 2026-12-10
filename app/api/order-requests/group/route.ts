import { and, eq, inArray, sql } from "drizzle-orm";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db/drizzle";
import { member, orderRequest, organization } from "@/db/schema";
import { auth } from "@/lib/auth";
import { createOrderRequestFolder } from "@/lib/google-drive";
import { isOrderFinalized } from "@/lib/order-request";

const groupReviewSchema = z.object({
  orderRequestIds: z.array(z.string().min(1)).min(1).max(100),
  totalCosts: z
    .number()
    .finite()
    .nonnegative()
    .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6),
  decision: z.enum(["accepted", "declined"]),
});

function formatCents(cents: number) {
  const sign = cents < 0 ? "-" : "";
  const absoluteCents = Math.abs(cents);
  return `${sign}${Math.floor(absoluteCents / 100)}.${String(absoluteCents % 100).padStart(2, "0")}`;
}

export async function POST(request: Request) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = groupReviewSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid grouped order review",
        details: parsed.error.flatten(),
      },
      { status: 400 }
    );
  }

  const { orderRequestIds, decision, totalCosts } = parsed.data;
  if (new Set(orderRequestIds).size !== orderRequestIds.length) {
    return NextResponse.json(
      { error: "Order item IDs must be unique" },
      { status: 400 }
    );
  }

  const foundItems = await db.query.orderRequest.findMany({
    where: inArray(orderRequest.id, orderRequestIds),
  });
  const itemsById = new Map(foundItems.map((item) => [item.id, item]));
  const items = orderRequestIds.flatMap((id) => {
    const item = itemsById.get(id);
    return item ? [item] : [];
  });
  if (
    items.length !== orderRequestIds.length ||
    items.some(
      (item) => item.status !== "owner_review" && item.status !== "pending"
    )
  ) {
    return NextResponse.json(
      {
        error:
          "One or more selected order items are missing or no longer incoming",
      },
      { status: 409 }
    );
  }

  const organizationIds = [
    ...new Set(items.map((item) => item.organizationId)),
  ];
  const memberships = await db
    .select({ organizationId: member.organizationId, role: member.role })
    .from(member)
    .where(
      and(
        inArray(member.organizationId, organizationIds),
        eq(member.userId, session.user.id)
      )
    );
  const isGlobalBoardMember = Boolean(
    await db.query.member.findFirst({
      where: and(eq(member.userId, session.user.id), eq(member.role, "board")),
      columns: { id: true },
    })
  );
  const membershipsByOrganization = new Map(
    memberships.map((membership) => [
      membership.organizationId,
      membership.role,
    ])
  );
  const canReviewEveryItem = items.every((item) => {
    const role = membershipsByOrganization.get(item.organizationId);
    const decisionAllowedStatus =
      item.status === "owner_review" || item.status === "pending";

    return (
      (role === "owner" && item.status === "owner_review") ||
      role === "admin" ||
      (role === "treasurer" && decisionAllowedStatus) ||
      (isGlobalBoardMember && decisionAllowedStatus)
    );
  });
  if (!canReviewEveryItem) {
    return NextResponse.json(
      { error: "You are not authorized to review every selected order item" },
      { status: 403 }
    );
  }

  const subtotalCents = items.reduce(
    (sum, item) =>
      sum + Math.round(Number(item.pricePerPiece) * item.amount * 100),
    0
  );
  const totalCents = Math.round(totalCosts * 100);
  const additionalCents = totalCents - subtotalCents;
  const baseShareCents = Math.trunc(additionalCents / items.length);
  const remainderCents = additionalCents - baseShareCents * items.length;
  const itemCosts = items.map((item, index) => {
    const remainderShare =
      index < Math.abs(remainderCents) ? Math.sign(remainderCents) : 0;
    return {
      id: item.id,
      additionalCosts: formatCents(baseShareCents + remainderShare),
    };
  });
  const finalizedCases = sql.join(
    items.map((item, index) => {
      const additionalCosts = Number(itemCosts[index].additionalCosts);
      return sql`WHEN ${item.id} THEN ${isOrderFinalized({
        status: decision,
        accepted: decision === "accepted" ? "accepted" : "denied",
        additionalCosts,
        invoiceAdded: item.invoiceAdded,
        photoNeeded: item.photoNeeded,
        photoUploaded: item.photoUploaded,
      })}`;
    }),
    sql` `
  );

  if (decision === "accepted") {
    const organizations = await db.query.organization.findMany({
      where: inArray(organization.id, organizationIds),
    });
    const organizationsById = new Map(
      organizations.map((organizationRow) => [
        organizationRow.id,
        organizationRow,
      ])
    );
    if (
      organizationIds.some((id) => !organizationsById.get(id)?.driveFolderId)
    ) {
      return NextResponse.json(
        {
          error:
            "A selected organization has no configured Google Drive folder.",
        },
        { status: 400 }
      );
    }

    const folderResults = await Promise.all(
      items.map((item) =>
        createOrderRequestFolder({
          organizationFolderId:
            organizationsById.get(item.organizationId)?.driveFolderId ?? "",
          orderTitle: item.orderName,
          orderedDate: item.orderedDate,
          itemLink: item.link || item.description,
        })
      )
    );
    const failedFolder = folderResults.find((result) => !result.success);
    if (failedFolder && !failedFolder.success) {
      return NextResponse.json({ error: failedFolder.error }, { status: 502 });
    }
  }

  const groupedId = crypto.randomUUID();
  const additionalCostCases = sql.join(
    itemCosts.map(
      (item) => sql`WHEN ${item.id} THEN ${item.additionalCosts}::numeric`
    ),
    sql` `
  );
  const ids = sql.join(
    orderRequestIds.map((id) => sql`${id}`),
    sql`, `
  );

  try {
    await db.execute(sql`
      UPDATE "order_request"
      SET
        "grouped_id" = ${groupedId},
        "additional_costs" = CASE "id"
          ${additionalCostCases}
        END,
        "finalized" = CASE "id"
          ${finalizedCases}
        END,
        "status" = ${decision}::order_request_status,
        "accepted" = ${decision === "accepted" ? "accepted" : "denied"}::order_acceptance_status,
        "approved_by" = CASE
          WHEN ${decision === "accepted"} THEN ${session.user.name}
          ELSE "approved_by"
        END,
        "updated_at" = ${new Date()}
      WHERE "id" IN (${ids})
    `);
  } catch (error) {
    console.error("Failed to save grouped order review", error);
    return NextResponse.json(
      { error: "Could not save grouped order review. Check application logs." },
      { status: 500 }
    );
  }

  return NextResponse.json({ success: true, groupedId });
}
