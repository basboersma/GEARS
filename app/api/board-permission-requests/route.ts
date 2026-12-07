import { and, eq, gt, inArray } from "drizzle-orm";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db/drizzle";
import {
  board,
  boardPermissionRequest,
  dashboardNotification,
  member,
  organization,
  user,
} from "@/db/schema";
import { auth } from "@/lib/auth";

const requestSchema = z.object({
  organizationId: z.string().min(1),
  action: z.enum(["budget", "gma"]),
  target: z.string().min(1),
});

const budgetTargetSchema = z.object({
  budget: z.number().finite().min(0),
});

const senderEmailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const trailingSlashPattern = /\/$/;
const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character] ?? character;
  });

async function notifyBoardOfBudgetRequest({
  requestId,
  organizationId,
  organizationName,
  budget,
  requesterName,
  recipients,
}: {
  requestId: string;
  organizationId: string;
  organizationName: string;
  budget: number;
  requesterName: string;
  recipients: Array<{
    userId: string;
    email: string;
    name: string;
    position: string;
  }>;
}) {
  const apiKey = process.env.RESEND_API_KEY;
  const senderAddress = process.env.EMAIL_SENDER_ADDRESS?.trim();
  if (!(apiKey && senderAddress && senderEmailPattern.test(senderAddress))) {
    return { sent: 0, failed: recipients.length };
  }

  const senderName = process.env.EMAIL_SENDER_NAME?.trim() || "GEARS";
  const appUrl = (
    process.env.NEXT_PUBLIC_APP_URL?.trim() ||
    process.env.BETTER_AUTH_URL?.trim() ||
    "https://gearsnl.org"
  ).replace(trailingSlashPattern, "");
  const reviewUrl = `${appUrl}/dashboard/treasurer?organizationId=${encodeURIComponent(organizationId)}&permissionRequestId=${encodeURIComponent(requestId)}`;
  const formattedBudget = new Intl.NumberFormat("en-NL", {
    style: "currency",
    currency: "EUR",
  }).format(budget);
  const safeOrganizationName = escapeHtml(organizationName);
  const safeRequesterName = escapeHtml(requesterName);
  const { Resend } = await import("resend");
  const resend = new Resend(apiKey);
  const results = await Promise.all(
    recipients.map(async (recipient) => {
      try {
        const result = await resend.emails.send({
          from: `${senderName} <${senderAddress}>`,
          to: [recipient.email],
          subject: `Budget change approval requested: ${organizationName}`,
          html: `<p>Hello ${escapeHtml(recipient.name)},</p><p>${safeRequesterName} proposed changing the budget for <strong>${safeOrganizationName}</strong> to <strong>${formattedBudget}</strong>.</p><p>As a board member (${escapeHtml(recipient.position)}), please review the proposal and approve it with your board password or reject it:</p><p><a href="${reviewUrl}">Review budget proposal</a></p><p>You may need to sign in first; after signing in, GEARS will return you to this request.</p>`,
          text: `Hello ${recipient.name},\n\n${requesterName} proposed changing the budget for ${organizationName} to ${formattedBudget}.\n\nAs a board member (${recipient.position}), review the proposal and approve it with your board password or reject it:\n${reviewUrl}\n\nYou may need to sign in first; after signing in, GEARS will return you to this request.`,
        });

        if (result.error) {
          console.error("Resend reported a board budget notification error", {
            requestId,
            recipient: recipient.email,
            error: result.error,
          });
          return false;
        }
        return true;
      } catch (error) {
        console.error("Unable to send board budget notification", {
          requestId,
          recipient: recipient.email,
          error,
        });
        return false;
      }
    })
  );
  const sent = results.filter(Boolean).length;
  return { sent, failed: results.length - sent };
}

function getRequestedBudget(action: "budget" | "gma", target: string) {
  if (action !== "budget") {
    return { budget: null };
  }
  let parsedTarget: unknown;
  try {
    parsedTarget = JSON.parse(target);
  } catch {
    return { error: "Enter a valid budget amount." };
  }
  const parsedBudget = budgetTargetSchema.safeParse(parsedTarget);
  if (!parsedBudget.success) {
    return { error: "Enter a valid non-negative budget." };
  }
  return { budget: parsedBudget.data.budget };
}

async function getRequestAccess(
  organizationId: string,
  action: "budget" | "gma",
  userId: string
) {
  const [membership, globalBoardMembership, organizationRow, assignments] =
    await Promise.all([
      db.query.member.findFirst({
        where: and(
          eq(member.organizationId, organizationId),
          eq(member.userId, userId),
          inArray(member.role, ["owner", "admin"])
        ),
      }),
      action === "budget"
        ? db.query.member.findFirst({
            where: and(eq(member.userId, userId), eq(member.role, "board")),
            columns: { id: true },
          })
        : Promise.resolve(null),
      db.query.organization.findFirst({
        where: eq(organization.id, organizationId),
      }),
      action === "budget"
        ? db
            .select({
              memberId: board.memberId,
              userId: member.userId,
              email: user.email,
              name: user.name,
              position: board.position,
            })
            .from(board)
            .innerJoin(member, eq(board.memberId, member.id))
            .innerJoin(user, eq(member.userId, user.id))
            .where(eq(board.organizationId, organizationId))
        : Promise.resolve([]),
    ]);

  if (!organizationRow) {
    return { error: "Organization not found.", status: 404 as const };
  }

  const requesterIsBoardMember = assignments.some(
    (entry) => entry.userId === userId
  );
  const allowed =
    Boolean(membership) ||
    (action === "budget" &&
      (requesterIsBoardMember || Boolean(globalBoardMembership)));
  if (!allowed) {
    return {
      error: "Admin or assigned board member access required.",
      status: 403 as const,
    };
  }

  if (action === "budget" && assignments.length === 0) {
    return {
      error: "Assign board members before requesting budget approval.",
      status: 400 as const,
    };
  }

  return { organizationRow, assignments };
}

async function getPendingRequest(
  organizationId: string,
  action: "budget" | "gma",
  target: string,
  budget: number | null,
  userId: string,
  now: Date
) {
  const existing = await db.query.boardPermissionRequest.findFirst({
    where: and(
      eq(boardPermissionRequest.organizationId, organizationId),
      eq(boardPermissionRequest.action, action),
      eq(boardPermissionRequest.status, "pending"),
      gt(boardPermissionRequest.expiresAt, now)
    ),
  });

  let existingBudget: number | null = null;
  if (existing && action === "budget") {
    try {
      const target = budgetTargetSchema.safeParse(JSON.parse(existing.target));
      existingBudget = target.success ? target.data.budget : null;
    } catch {
      existingBudget = null;
    }
  }
  if (existing && (action !== "budget" || existingBudget !== budget)) {
    return {
      error: "Another request is already awaiting board approval.",
      status: 409 as const,
    };
  }

  const requestId = existing?.id ?? crypto.randomUUID();
  const expiresAt =
    existing?.expiresAt ?? new Date(now.getTime() + 7 * 86_400_000);
  if (!existing) {
    await db.insert(boardPermissionRequest).values({
      id: requestId,
      organizationId,
      requestedByUserId: userId,
      action,
      target,
      status: "pending",
      expiresAt,
      createdAt: now,
      updatedAt: now,
    });
  }
  return { requestId, expiresAt, isNew: !existing };
}

async function createRequestNotifications({
  action,
  assignments,
  expiresAt,
  organizationId,
  organizationName,
  organizationSlug,
  requesterName,
  requestId,
  now,
}: {
  action: "budget" | "gma";
  assignments: Array<{
    userId: string;
  }>;
  expiresAt: Date;
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  requesterName: string;
  requestId: string;
  now: Date;
}) {
  if (action === "budget") {
    const requestUrl = `/dashboard/treasurer?organizationId=${encodeURIComponent(organizationId)}&permissionRequestId=${encodeURIComponent(requestId)}`;
    await db.insert(dashboardNotification).values(
      assignments.map((assignment) => ({
        id: crypto.randomUUID(),
        organizationId,
        userId: assignment.userId,
        type: "budget",
        title: "Budget change approval requested",
        body: `${requesterName} proposed a budget change for ${organizationName}.`,
        link: requestUrl,
        requestId,
        expiresAt,
        read: false,
        createdAt: now,
      }))
    );
    return;
  }

  await db.insert(dashboardNotification).values({
    id: crypto.randomUUID(),
    organizationId,
    type: "budget",
    title: "Board permission requested",
    body: `${requesterName} requested board permission to open a GMA.`,
    link: `/dashboard/organization/${organizationSlug}/gma?permissionRequestId=${requestId}`,
    requestId,
    expiresAt,
    read: false,
    createdAt: now,
  });
}

export async function POST(request: Request) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const parsed = requestSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid permission request" },
      { status: 400 }
    );
  }

  const targetBudget = getRequestedBudget(
    parsed.data.action,
    parsed.data.target
  );
  if ("error" in targetBudget) {
    return NextResponse.json({ error: targetBudget.error }, { status: 400 });
  }
  const budget = targetBudget.budget;
  const requesterName = session.user.name || session.user.email;
  const access = await getRequestAccess(
    parsed.data.organizationId,
    parsed.data.action,
    session.user.id
  );
  if ("error" in access) {
    return NextResponse.json(
      { error: access.error },
      { status: access.status }
    );
  }

  const now = new Date();
  const pendingRequest = await getPendingRequest(
    parsed.data.organizationId,
    parsed.data.action,
    parsed.data.target,
    budget,
    session.user.id,
    now
  );
  if ("error" in pendingRequest) {
    return NextResponse.json(
      { error: pendingRequest.error },
      { status: pendingRequest.status }
    );
  }

  if (pendingRequest.isNew) {
    await createRequestNotifications({
      action: parsed.data.action,
      assignments: access.assignments,
      expiresAt: pendingRequest.expiresAt,
      organizationId: parsed.data.organizationId,
      organizationName: access.organizationRow.name,
      organizationSlug:
        access.organizationRow.slug ?? access.organizationRow.id,
      requesterName,
      requestId: pendingRequest.requestId,
      now,
    });
  }

  if (parsed.data.action === "budget" && budget !== null) {
    const emailResult = await notifyBoardOfBudgetRequest({
      requestId: pendingRequest.requestId,
      organizationId: parsed.data.organizationId,
      organizationName: access.organizationRow.name,
      budget,
      requesterName,
      recipients: access.assignments,
    });

    if (emailResult.failed > 0) {
      return NextResponse.json(
        {
          requestId: pendingRequest.requestId,
          error: `The request is saved, but email could not be sent to ${emailResult.failed} board member(s). Retry to send the notifications again.`,
        },
        { status: 502 }
      );
    }
  }

  return NextResponse.json({
    requestId: pendingRequest.requestId,
    expiresAt: pendingRequest.expiresAt,
  });
}
