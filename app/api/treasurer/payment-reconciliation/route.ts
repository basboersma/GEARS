import { and, eq, inArray } from "drizzle-orm";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db/drizzle";
import {
  member,
  orderRequest,
  organizationDepartment,
  reimbursementRequest,
  studentProfile,
  treasurerPaymentReconciliation,
  user,
} from "@/db/schema";
import { auth } from "@/lib/auth";

const normalizeIban = (iban: string) => iban.replace(/\s+/g, "").toUpperCase();

const transactionSchema = z.object({
  id: z.string().min(1).max(500),
  date: z.string().max(100),
  amount: z.number().finite(),
  counterparty: z.string().max(500),
  counterpartyIban: z.string().max(100),
  description: z.string().max(2000),
  reference: z.string().max(500),
  attachmentLinks: z
    .array(z.object({ label: z.string().max(500), url: z.string().url() }))
    .optional(),
  invoiceCommittee: z
    .object({
      organizationId: z.string().min(1).max(500),
      organizationName: z.string().max(500),
      department: z.string().max(255),
    })
    .optional(),
  membershipFee: z
    .object({
      memberId: z.string().min(1).max(500),
      memberName: z.string().max(500),
      organizationId: z.string().min(1).max(500),
      organizationName: z.string().max(500),
      department: z.string().max(255),
    })
    .optional(),
});

const stateSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  transactions: z.array(transactionSchema).min(1).max(5000),
  matches: z.record(z.string(), z.array(z.string().min(1).max(500)).max(5000)),
});

async function getTreasurerOrganizationIds(userId: string) {
  const memberships = await db
    .select({
      organizationId: member.organizationId,
      role: member.role,
    })
    .from(member)
    .where(
      and(
        eq(member.userId, userId),
        inArray(member.role, ["admin", "board", "treasurer"])
      )
    );
  if (memberships.length === 0) {
    return null;
  }
  if (memberships.some(({ role }) => role === "admin" || role === "board")) {
    const organizations = await db.query.organization.findMany({
      columns: { id: true },
    });
    return organizations.map(({ id }) => id);
  }
  return [...new Set(memberships.map(({ organizationId }) => organizationId))];
}

async function getAuthorizedUser() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) {
    return {
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }
  const organizationIds = await getTreasurerOrganizationIds(session.user.id);
  if (!organizationIds?.length) {
    return {
      response: NextResponse.json(
        { error: "Treasurer access is required" },
        { status: 403 }
      ),
    };
  }
  return { session, organizationIds };
}

async function validateTransactionClassifications(
  transactions: z.infer<typeof transactionSchema>[],
  organizationIds: string[]
) {
  const invoiceClassifications = transactions
    .map((transaction) => transaction.invoiceCommittee)
    .filter(
      (classification): classification is NonNullable<typeof classification> =>
        Boolean(classification?.department)
    );
  if (invoiceClassifications.length) {
    const departments = await db
      .select({
        organizationId: organizationDepartment.organizationId,
        name: organizationDepartment.name,
      })
      .from(organizationDepartment)
      .where(inArray(organizationDepartment.organizationId, organizationIds));
    if (
      invoiceClassifications.some(
        (classification) =>
          !departments.some(
            (department) =>
              department.organizationId === classification.organizationId &&
              department.name === classification.department
          )
      )
    ) {
      return NextResponse.json(
        {
          error: "Invoice departments must belong to their selected committee.",
        },
        { status: 400 }
      );
    }
  }
  if (
    transactions.some(
      (transaction) =>
        transaction.membershipFee &&
        transaction.membershipFee.department !== "Membership fees"
    )
  ) {
    return NextResponse.json(
      { error: "Membership fee classifications must use their assigned type." },
      { status: 400 }
    );
  }
  return null;
}

export async function GET() {
  const access = await getAuthorizedUser();
  if ("response" in access) {
    return access.response;
  }
  const [saved] = await db
    .select()
    .from(treasurerPaymentReconciliation)
    .where(eq(treasurerPaymentReconciliation.userId, access.session.user.id))
    .limit(1);
  return NextResponse.json(
    saved
      ? {
          filename: saved.filename,
          transactions: saved.transactions,
          matches: saved.matches,
        }
      : null
  );
}

export async function PUT(request: Request) {
  const access = await getAuthorizedUser();
  if ("response" in access) {
    return access.response;
  }
  const payload = await request.json().catch(() => null);
  const parsed = stateSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid payment reconciliation data" },
      { status: 400 }
    );
  }

  const { filename, transactions, matches } = parsed.data;
  const transactionIds = new Set(transactions.map(({ id }) => id));
  if (transactionIds.size !== transactions.length) {
    return NextResponse.json(
      { error: "Payment rows must have unique identifiers" },
      { status: 400 }
    );
  }
  const linkedPaymentIds = Object.keys(matches);
  if (linkedPaymentIds.some((id) => !transactionIds.has(id))) {
    return NextResponse.json(
      { error: "A match refers to an unknown payment row" },
      { status: 400 }
    );
  }
  const linkedComponents = Object.values(matches).flat();
  if (new Set(linkedComponents).size !== linkedComponents.length) {
    return NextResponse.json(
      { error: "An item can only be linked to one payment" },
      { status: 400 }
    );
  }

  const [acceptedOrders, acceptedReimbursements] = await Promise.all([
    db.query.orderRequest.findMany({
      where: and(
        inArray(orderRequest.organizationId, access.organizationIds),
        eq(orderRequest.status, "accepted"),
        eq(orderRequest.accepted, "accepted"),
        eq(orderRequest.canceled, false)
      ),
      columns: { id: true, groupedId: true },
    }),
    db.query.reimbursementRequest.findMany({
      where: and(
        inArray(reimbursementRequest.organizationId, access.organizationIds),
        inArray(reimbursementRequest.status, ["accepted", "successful"])
      ),
      columns: { id: true },
    }),
  ]);
  const validComponents = new Set<string>();
  for (const order of acceptedOrders) {
    validComponents.add(`order:${order.id}`);
    if (order.groupedId) {
      validComponents.add(`group:${order.groupedId}`);
    }
  }
  for (const reimbursement of acceptedReimbursements) {
    validComponents.add(`reimbursement:${reimbursement.id}`);
  }
  if (linkedComponents.some((component) => !validComponents.has(component))) {
    return NextResponse.json(
      { error: "A linked item is no longer available for reconciliation" },
      { status: 409 }
    );
  }

  const membershipFeeTransactions = transactions.filter(
    (transaction) => transaction.membershipFee
  );
  if (membershipFeeTransactions.length) {
    const feeMemberIds = membershipFeeTransactions.map(
      (transaction) => transaction.membershipFee?.memberId ?? ""
    );
    const feeMembers = await db
      .select({
        memberId: member.id,
        organizationId: member.organizationId,
        ibanNumber: studentProfile.ibanNumber,
      })
      .from(member)
      .innerJoin(user, eq(member.userId, user.id))
      .innerJoin(studentProfile, eq(studentProfile.userId, user.id))
      .where(
        and(
          inArray(member.id, feeMemberIds),
          inArray(member.organizationId, access.organizationIds)
        )
      );
    for (const transaction of membershipFeeTransactions) {
      const membershipFee = transaction.membershipFee;
      const matchedMember = feeMembers.find(
        (candidate) =>
          candidate.memberId === membershipFee?.memberId &&
          candidate.organizationId === membershipFee.organizationId
      );
      if (
        !matchedMember ||
        normalizeIban(matchedMember.ibanNumber) !==
          normalizeIban(transaction.counterpartyIban)
      ) {
        return NextResponse.json(
          {
            error:
              "Membership fee assignments must match an authorized member IBAN.",
          },
          { status: 400 }
        );
      }
    }
  }

  if (
    transactions.some(
      (transaction) =>
        transaction.invoiceCommittee &&
        !access.organizationIds.includes(
          transaction.invoiceCommittee.organizationId
        )
    )
  ) {
    return NextResponse.json(
      {
        error:
          "Invoice classifications must belong to an authorized committee.",
      },
      { status: 403 }
    );
  }

  const classificationError = await validateTransactionClassifications(
    transactions,
    access.organizationIds
  );
  if (classificationError) {
    return classificationError;
  }

  await db
    .insert(treasurerPaymentReconciliation)
    .values({
      userId: access.session.user.id,
      filename,
      transactions,
      matches,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: treasurerPaymentReconciliation.userId,
      set: {
        filename,
        transactions,
        matches,
        updatedAt: new Date(),
      },
    });

  return NextResponse.json({ success: true });
}
