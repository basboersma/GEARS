import { and, eq, inArray, sql } from "drizzle-orm";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { db } from "@/db/drizzle";
import {
  member,
  organization,
  organizationDepartment,
  studentProfile,
  treasurerPaymentReconciliation,
  user,
} from "@/db/schema";
import { auth } from "@/lib/auth";
import { uploadTreasurerPaymentInvoice } from "@/lib/google-drive";

const MAX_INVOICE_SIZE = 20 * 1024 * 1024;
const normalizeIban = (iban: string) => iban.replace(/\s+/g, "").toUpperCase();

async function getAccess() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) {
    return {
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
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
    return {
      response: NextResponse.json(
        { error: "Treasurer access is required" },
        { status: 403 }
      ),
    };
  }
  const organizationIds = memberships.some(
    ({ role }) => role === "admin" || role === "board"
  )
    ? (await db.query.organization.findMany({ columns: { id: true } })).map(
        ({ id }) => id
      )
    : [...new Set(memberships.map(({ organizationId }) => organizationId))];
  return { session, organizationIds };
}

async function getSavedState(userId: string) {
  const [saved] = await db
    .select()
    .from(treasurerPaymentReconciliation)
    .where(eq(treasurerPaymentReconciliation.userId, userId))
    .limit(1);
  return saved;
}

type SavedPayment = NonNullable<
  Awaited<ReturnType<typeof getSavedState>>
>["transactions"][number];

class PaymentActionError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function addInvoiceToPayment({
  formData,
  payment,
  transactionId,
  organizationIds,
}: {
  formData: FormData;
  payment: SavedPayment;
  transactionId: string;
  organizationIds: string[];
}) {
  const file = formData.get("file");
  const organizationId = formData.get("organizationId");
  const departmentNameValue = formData.get("departmentName");
  const explanation = formData.get("explanation");
  if (
    !(file instanceof File) ||
    typeof organizationId !== "string" ||
    typeof explanation !== "string" ||
    (departmentNameValue !== null && typeof departmentNameValue !== "string")
  ) {
    throw new PaymentActionError(
      "Invoice, committee and explanation are required.",
      400
    );
  }
  if (!file.size || file.size > MAX_INVOICE_SIZE) {
    throw new PaymentActionError(
      "The invoice must be no larger than 20 MB.",
      413
    );
  }
  if (!organizationIds.includes(organizationId)) {
    throw new PaymentActionError(
      "You cannot add invoices to this committee.",
      403
    );
  }
  const [committee] = await db
    .select({
      name: organization.name,
      driveFolderId: organization.driveFolderId,
    })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .limit(1);
  if (!committee?.driveFolderId) {
    throw new PaymentActionError(
      "This committee has no Google Drive folder configured.",
      409
    );
  }

  let departmentName: string | undefined;
  if (departmentNameValue) {
    const [department] = await db
      .select({ name: organizationDepartment.name })
      .from(organizationDepartment)
      .where(
        and(
          eq(organizationDepartment.name, departmentNameValue),
          eq(organizationDepartment.organizationId, organizationId)
        )
      )
      .limit(1);
    if (!department) {
      throw new PaymentActionError(
        "The selected department does not belong to this committee.",
        400
      );
    }
    departmentName = department.name;
  }

  const uploaded = await uploadTreasurerPaymentInvoice({
    organizationFolderId: committee.driveFolderId,
    departmentName,
    transactionId,
    explanation,
    file,
  });
  if (!uploaded.success) {
    throw new PaymentActionError(
      uploaded.error ?? "Invoice upload failed.",
      502
    );
  }
  if (!uploaded.file.webViewLink) {
    throw new PaymentActionError(
      "The invoice uploaded but Drive did not return a link.",
      502
    );
  }
  return {
    ...payment,
    invoiceCommittee: {
      organizationId,
      organizationName: committee.name,
      department: departmentName ?? "",
    },
    attachmentLinks: [
      ...(payment.attachmentLinks ?? []),
      { label: uploaded.file.name, url: uploaded.file.webViewLink },
    ],
  };
}

async function assignMembershipFee({
  formData,
  payment,
  organizationIds,
}: {
  formData: FormData;
  payment: SavedPayment;
  organizationIds: string[];
}) {
  const memberId = formData.get("memberId");
  if (typeof memberId !== "string" || !memberId) {
    throw new PaymentActionError(
      "Select a member to assign this membership fee.",
      400
    );
  }
  const [candidate] = await db
    .select({
      memberId: member.id,
      organizationId: organization.id,
      organizationName: organization.name,
      name: user.name,
      ibanNumber: studentProfile.ibanNumber,
    })
    .from(member)
    .innerJoin(user, eq(member.userId, user.id))
    .innerJoin(studentProfile, eq(studentProfile.userId, user.id))
    .innerJoin(organization, eq(member.organizationId, organization.id))
    .where(
      and(
        eq(member.id, memberId),
        inArray(member.organizationId, organizationIds)
      )
    )
    .limit(1);
  if (
    !candidate ||
    normalizeIban(candidate.ibanNumber) !==
      normalizeIban(payment.counterpartyIban)
  ) {
    throw new PaymentActionError(
      "The selected member’s IBAN does not match this transaction.",
      400
    );
  }
  return {
    ...payment,
    membershipFee: {
      memberId: candidate.memberId,
      memberName: candidate.name,
      organizationId: candidate.organizationId,
      organizationName: candidate.organizationName,
      department: "Membership fees",
    },
  };
}

export async function GET(request: Request) {
  const access = await getAccess();
  if ("response" in access) {
    return access.response;
  }
  const transactionId = new URL(request.url).searchParams.get("transactionId");
  if (!transactionId) {
    return NextResponse.json(
      { error: "A transaction ID is required." },
      { status: 400 }
    );
  }
  const saved = await getSavedState(access.session.user.id);
  const transaction = saved?.transactions.find(
    (payment) => payment.id === transactionId
  );
  if (!transaction) {
    return NextResponse.json(
      { error: "Transaction was not found in your saved statement." },
      { status: 404 }
    );
  }
  if (!transaction.counterpartyIban.trim()) {
    return NextResponse.json({
      candidates: [],
      message: "This transaction has no counterparty IBAN.",
    });
  }
  const candidates = await db
    .select({
      memberId: member.id,
      organizationId: organization.id,
      organizationName: organization.name,
      departmentId: organizationDepartment.id,
      departmentName: organizationDepartment.name,
      name: user.name,
      ibanNumber: studentProfile.ibanNumber,
    })
    .from(member)
    .innerJoin(user, eq(member.userId, user.id))
    .innerJoin(studentProfile, eq(studentProfile.userId, user.id))
    .innerJoin(organization, eq(member.organizationId, organization.id))
    .leftJoin(
      organizationDepartment,
      eq(organizationDepartment.organizationId, organization.id)
    )
    .where(
      and(
        inArray(member.organizationId, access.organizationIds),
        sql`upper(regexp_replace(${studentProfile.ibanNumber}, '\\s', '', 'g')) = ${normalizeIban(transaction.counterpartyIban)}`
      )
    );
  const exactCandidates = candidates
    .filter(
      (candidate) =>
        normalizeIban(candidate.ibanNumber) ===
        normalizeIban(transaction.counterpartyIban)
    )
    .map(
      ({
        ibanNumber: _iban,
        departmentId: _departmentId,
        departmentName: _departmentName,
        ...candidate
      }) => candidate
    );
  return NextResponse.json({
    candidates: Array.from(
      new Map(
        exactCandidates.map((candidate) => [candidate.memberId, candidate])
      ).values()
    ),
  });
}

export async function POST(request: Request) {
  const access = await getAccess();
  if ("response" in access) {
    return access.response;
  }
  const formData = await request.formData();
  const action = formData.get("action");
  const transactionIdValue = formData.get("transactionId");
  if (typeof transactionIdValue !== "string" || !transactionIdValue) {
    return NextResponse.json(
      { error: "A transaction ID is required." },
      { status: 400 }
    );
  }
  const saved = await getSavedState(access.session.user.id);
  if (!saved) {
    return NextResponse.json(
      { error: "No saved payment statement was found." },
      { status: 404 }
    );
  }
  const transactionIndex = saved.transactions.findIndex(
    (payment) => payment.id === transactionIdValue
  );
  if (transactionIndex < 0) {
    return NextResponse.json(
      { error: "Transaction was not found in your saved statement." },
      { status: 404 }
    );
  }
  const payment = saved.transactions[transactionIndex];
  try {
    let updatedPayment: SavedPayment | null = null;
    if (action === "invoice") {
      updatedPayment = await addInvoiceToPayment({
        formData,
        payment,
        transactionId: transactionIdValue,
        organizationIds: access.organizationIds,
      });
    } else if (action === "membership-fee") {
      updatedPayment = await assignMembershipFee({
        formData,
        payment,
        organizationIds: access.organizationIds,
      });
    }
    if (!updatedPayment) {
      throw new PaymentActionError("Unknown transaction action.", 400);
    }
    const transactions = [...saved.transactions];
    transactions[transactionIndex] = updatedPayment;
    await db
      .update(treasurerPaymentReconciliation)
      .set({ transactions, updatedAt: new Date() })
      .where(eq(treasurerPaymentReconciliation.userId, access.session.user.id));
    return NextResponse.json({ transaction: updatedPayment });
  } catch (error) {
    if (error instanceof PaymentActionError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status }
      );
    }
    console.error("Failed to update treasurer payment transaction", error);
    return NextResponse.json(
      { error: "Could not update the payment transaction." },
      { status: 500 }
    );
  }
}
