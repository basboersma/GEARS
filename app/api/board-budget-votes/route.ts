import { and, eq } from "drizzle-orm";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db/drizzle";
import {
  board,
  boardDecision,
  boardPermissionRequest,
  boardPermissionVote,
  dashboardNotification,
  member,
  organization,
} from "@/db/schema";
import { auth } from "@/lib/auth";

const voteSchema = z.object({
  requestId: z.string().min(1),
  decision: z.enum(["approved", "rejected"]),
  password: z.string().optional(),
});

const budgetTargetSchema = z.object({
  budget: z.number().finite().min(0),
});

export async function POST(request: Request) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) {
    return NextResponse.json(
      { error: "Please sign in to vote." },
      { status: 401 }
    );
  }

  const parsed = voteSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid board vote." }, { status: 400 });
  }

  const permissionRequest = await db.query.boardPermissionRequest.findFirst({
    where: eq(boardPermissionRequest.id, parsed.data.requestId),
  });
  if (
    !permissionRequest ||
    permissionRequest.action !== "budget" ||
    permissionRequest.status !== "pending"
  ) {
    return NextResponse.json(
      { error: "This budget request is no longer active." },
      { status: 410 }
    );
  }

  const now = new Date();
  if (permissionRequest.expiresAt <= now) {
    await db
      .update(boardPermissionRequest)
      .set({ status: "expired", updatedAt: now })
      .where(eq(boardPermissionRequest.id, permissionRequest.id));
    return NextResponse.json(
      { error: "This budget request has expired." },
      { status: 410 }
    );
  }

  const boardMembership = await db
    .select({
      memberId: member.id,
      password: member.password,
    })
    .from(board)
    .innerJoin(member, eq(board.memberId, member.id))
    .where(
      and(
        eq(board.organizationId, permissionRequest.organizationId),
        eq(member.userId, session.user.id)
      )
    )
    .then((rows) => rows[0]);
  if (!boardMembership) {
    return NextResponse.json(
      { error: "Only an assigned board member can vote on this request." },
      { status: 403 }
    );
  }

  if (
    parsed.data.decision === "approved" &&
    (!boardMembership.password ||
      boardMembership.password !== parsed.data.password)
  ) {
    return NextResponse.json(
      { error: "The board password is incorrect or has not been set." },
      { status: 400 }
    );
  }

  const existingVote = await db.query.boardPermissionVote.findFirst({
    where: and(
      eq(boardPermissionVote.requestId, permissionRequest.id),
      eq(boardPermissionVote.memberId, boardMembership.memberId)
    ),
  });
  if (existingVote) {
    return NextResponse.json(
      { error: `You have already ${existingVote.decision} this request.` },
      { status: 409 }
    );
  }

  const [insertedVote] = await db
    .insert(boardPermissionVote)
    .values({
      id: crypto.randomUUID(),
      requestId: permissionRequest.id,
      memberId: boardMembership.memberId,
      decision: parsed.data.decision,
      createdAt: now,
    })
    .onConflictDoNothing()
    .returning({ id: boardPermissionVote.id });
  if (!insertedVote) {
    return NextResponse.json(
      { error: "You have already voted on this request." },
      { status: 409 }
    );
  }

  const [assignments, votes] = await Promise.all([
    db.query.board.findMany({
      where: eq(board.organizationId, permissionRequest.organizationId),
    }),
    db.query.boardPermissionVote.findMany({
      where: eq(boardPermissionVote.requestId, permissionRequest.id),
    }),
  ]);
  const assignedMemberIds = new Set(
    assignments.map((assignment) => assignment.memberId)
  );
  const activeVotes = votes.filter((vote) =>
    assignedMemberIds.has(vote.memberId)
  );
  const requiredApprovals = Math.floor(assignments.length / 2) + 1;
  const approvals = activeVotes.filter(
    (vote) => vote.decision === "approved"
  ).length;
  const rejections = activeVotes.filter(
    (vote) => vote.decision === "rejected"
  ).length;
  let status: "pending" | "approved" | "rejected" = "pending";

  if (approvals >= requiredApprovals) {
    let target: unknown;
    try {
      target = JSON.parse(permissionRequest.target);
    } catch {
      return NextResponse.json(
        { error: "The saved budget request is invalid." },
        { status: 500 }
      );
    }
    const budgetTarget = budgetTargetSchema.safeParse(target);
    if (!budgetTarget.success) {
      return NextResponse.json(
        { error: "The saved budget request is invalid." },
        { status: 500 }
      );
    }

    await db
      .update(organization)
      .set({ budget: budgetTarget.data.budget.toFixed(2) })
      .where(eq(organization.id, permissionRequest.organizationId));
    await db
      .update(boardDecision)
      .set({ approval: false, updatedAt: now })
      .where(
        eq(boardDecision.organizationId, permissionRequest.organizationId)
      );
    status = "approved";
  } else if (rejections > assignments.length - requiredApprovals) {
    status = "rejected";
  }

  if (status !== "pending") {
    await db
      .update(boardPermissionRequest)
      .set({ status, updatedAt: now })
      .where(eq(boardPermissionRequest.id, permissionRequest.id));
    await db
      .update(dashboardNotification)
      .set({ read: true })
      .where(eq(dashboardNotification.requestId, permissionRequest.id));
  }

  return NextResponse.json({
    status,
    approvals,
    rejections,
    requiredApprovals,
  });
}
