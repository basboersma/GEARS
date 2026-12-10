import { and, eq, inArray } from "drizzle-orm";
import { redirect } from "next/navigation";
import type { ComponentProps } from "react";
import { z } from "zod";
import { BoardBudgetApproval } from "@/components/owner-dashboard/board-budget-approval";
import { DashboardDataProvider } from "@/components/owner-dashboard/dashboard-data-context";
import { OwnerDashboardFrame } from "@/components/owner-dashboard/dashboard-frame";
import { OrdersPanel } from "@/components/owner-dashboard/OrdersPanel";
import { db } from "@/db/drizzle";
import {
  board,
  boardPermissionRequest,
  boardPermissionVote,
  member,
  organizationDepartment,
  organization as organizationTable,
  user as userTable,
} from "@/db/schema";
import { getBoardLockRequirements } from "@/lib/board-lock";
import { getOrganizations } from "@/server/organizations";
import { getTreasurerDashboardData } from "@/server/treasurer";
import { getCurrentUser } from "@/server/users";

const budgetTargetSchema = z.object({
  budget: z.number().finite().min(0),
});
const requestStatusSchema = z.enum([
  "pending",
  "approved",
  "rejected",
  "expired",
]);

interface TreasurerQuery {
  organizationId?: string;
  permissionRequestId?: string;
}
interface MembershipAccess {
  memberships: Array<{ organizationId: string; role: string }>;
  isAdmin: boolean;
  isGlobalBoardMember: boolean;
  isTeamTreasurer: boolean;
}
type AssignedBoardMembership = { memberId: string } | null;
type PermissionRequest = typeof boardPermissionRequest.$inferSelect;

function getCallbackURL(query: TreasurerQuery) {
  const callbackParams = new URLSearchParams();
  if (query.organizationId) {
    callbackParams.set("organizationId", query.organizationId);
  }
  if (query.permissionRequestId) {
    callbackParams.set("permissionRequestId", query.permissionRequestId);
  }
  return `/dashboard/treasurer${callbackParams.size ? `?${callbackParams.toString()}` : ""}`;
}

async function getMembershipAccess(userId: string): Promise<MembershipAccess> {
  const memberships = await db.query.member.findMany({
    where: and(
      eq(member.userId, userId),
      inArray(member.role, ["admin", "board", "treasurer"])
    ),
    columns: { organizationId: true, role: true },
  });
  return {
    memberships,
    isAdmin: memberships.some((membership) => membership.role === "admin"),
    isGlobalBoardMember: memberships.some(
      (membership) => membership.role === "board"
    ),
    isTeamTreasurer: memberships.some(
      (membership) => membership.role === "treasurer"
    ),
  };
}

async function getPermissionRequest(query: TreasurerQuery) {
  if (!query.permissionRequestId) {
    return null;
  }
  const request = await db.query.boardPermissionRequest.findFirst({
    where: and(
      eq(boardPermissionRequest.id, query.permissionRequestId),
      eq(boardPermissionRequest.action, "budget")
    ),
  });
  if (
    !request ||
    (query.organizationId && request.organizationId !== query.organizationId)
  ) {
    redirect("/dashboard");
  }
  return request;
}

async function getAssignedBoardMembership(
  request: PermissionRequest | null,
  userId: string
): Promise<AssignedBoardMembership> {
  if (!request) {
    return null;
  }
  const [assignment] = await db
    .select({ memberId: board.memberId })
    .from(board)
    .innerJoin(member, eq(board.memberId, member.id))
    .where(
      and(
        eq(board.organizationId, request.organizationId),
        eq(member.userId, userId)
      )
    );
  return assignment ?? null;
}

function ensurePageAccess(
  request: PermissionRequest | null,
  access: MembershipAccess,
  assignedBoardMembership: AssignedBoardMembership
) {
  const hasDashboardAccess =
    access.isAdmin || access.isGlobalBoardMember || access.isTeamTreasurer;
  if (
    (request && !(hasDashboardAccess || assignedBoardMembership)) ||
    !(request || hasDashboardAccess)
  ) {
    redirect("/dashboard");
  }
}

async function getDashboardOrganizations(
  access: MembershipAccess,
  request: PermissionRequest | null,
  userId: string
) {
  const allOrganizations = await getOrganizations();
  const organizationIds =
    access.isAdmin || access.isGlobalBoardMember
      ? allOrganizations.map((organization) => organization.id)
      : Array.from(
          new Set([
            ...access.memberships.map(
              (membership) => membership.organizationId
            ),
            ...(request ? [request.organizationId] : []),
          ])
        );
  const dashboardData = await getTreasurerDashboardData(organizationIds);
  const allowedOrganizationIds = new Set(organizationIds);
  const organizations = allOrganizations.filter((organization) =>
    allowedOrganizationIds.has(organization.id)
  );
  const requestOrganization = request
    ? await db.query.organization.findFirst({
        where: eq(organizationTable.id, request.organizationId),
      })
    : null;
  if (
    requestOrganization &&
    !organizations.some(
      (organization) => organization.id === requestOrganization.id
    )
  ) {
    organizations.push(requestOrganization);
  }
  const teamOrganizations = await Promise.all(
    organizations.map(async (organization) => ({
      id: organization.id,
      name: organization.name,
      budget: Number(organization.budget ?? 0),
      boardLock: await getBoardLockRequirements(organization.id, userId),
    }))
  );
  return {
    dashboardData,
    organizations,
    requestOrganization,
    teamOrganizations,
  };
}

async function getApprovalProps(
  request: PermissionRequest | null,
  organization:
    | NonNullable<Awaited<ReturnType<typeof db.query.organization.findFirst>>>
    | null
    | undefined,
  assignedBoardMembership: AssignedBoardMembership
): Promise<ComponentProps<typeof BoardBudgetApproval> | null> {
  if (!(request && organization)) {
    return null;
  }
  let target: unknown;
  try {
    target = JSON.parse(request.target);
  } catch {
    redirect("/dashboard");
  }
  const parsedTarget = budgetTargetSchema.safeParse(target);
  const parsedStatus = requestStatusSchema.safeParse(request.status);
  if (!(parsedTarget.success && parsedStatus.success)) {
    redirect("/dashboard");
  }

  const [requester, assignments, votes] = await Promise.all([
    db.query.user.findFirst({
      where: eq(userTable.id, request.requestedByUserId),
      columns: { name: true },
    }),
    db.query.board.findMany({
      where: eq(board.organizationId, request.organizationId),
    }),
    db.query.boardPermissionVote.findMany({
      where: eq(boardPermissionVote.requestId, request.id),
    }),
  ]);
  const assignedMemberIds = new Set(
    assignments.map((assignment) => assignment.memberId)
  );
  const activeVotes = votes.filter((vote) =>
    assignedMemberIds.has(vote.memberId)
  );
  const currentVote = votes.find(
    (vote) => vote.memberId === assignedBoardMembership?.memberId
  );
  return {
    requestId: request.id,
    organizationName: organization.name,
    requesterName: requester?.name ?? "A board member",
    proposedBudget: parsedTarget.data.budget,
    expiresAt: request.expiresAt.toISOString(),
    initialStatus:
      parsedStatus.data === "pending" && request.expiresAt <= new Date()
        ? "expired"
        : parsedStatus.data,
    initialVote:
      currentVote?.decision === "approved" ||
      currentVote?.decision === "rejected"
        ? currentVote.decision
        : null,
    initialApprovals: activeVotes.filter((vote) => vote.decision === "approved")
      .length,
    initialRejections: activeVotes.filter(
      (vote) => vote.decision === "rejected"
    ).length,
    requiredApprovals: Math.floor(assignments.length / 2) + 1,
    canVote: Boolean(assignedBoardMembership),
  };
}

function getViewerRole(access: MembershipAccess) {
  if (access.isAdmin) {
    return "admin";
  }
  if (access.isGlobalBoardMember) {
    return "board";
  }
  if (access.isTeamTreasurer) {
    return "treasurer";
  }
  return "member";
}

export default async function TreasurerPage({
  searchParams,
}: {
  searchParams: Promise<TreasurerQuery>;
}) {
  const query = await searchParams;
  const { user } = await getCurrentUser(getCallbackURL(query));
  const access = await getMembershipAccess(user.id);
  const request = await getPermissionRequest(query);
  const assignedBoardMembership = await getAssignedBoardMembership(
    request,
    user.id
  );
  ensurePageAccess(request, access, assignedBoardMembership);

  const {
    dashboardData,
    organizations,
    requestOrganization,
    teamOrganizations,
  } = await getDashboardOrganizations(access, request, user.id);
  const departmentRows = teamOrganizations.length
    ? await db
        .select({
          organizationId: organizationDepartment.organizationId,
          name: organizationDepartment.name,
        })
        .from(organizationDepartment)
        .where(
          inArray(
            organizationDepartment.organizationId,
            teamOrganizations.map(({ id }) => id)
          )
        )
    : [];
  const committeesWithDepartments = teamOrganizations.map((committee) => ({
    ...committee,
    departments: departmentRows
      .filter((department) => department.organizationId === committee.id)
      .map(({ name }) => name),
  }));
  const approvalProps = await getApprovalProps(
    request,
    requestOrganization,
    assignedBoardMembership
  );

  return (
    <DashboardDataProvider value={dashboardData}>
      <OwnerDashboardFrame
        activePage="treasurer"
        organizationName={approvalProps?.organizationName ?? "Treasurer"}
        organizationSlug={organizations[0]?.slug ?? ""}
        organizations={organizations}
        userEmail={user.email}
        userName={user.name}
        viewerRole={getViewerRole(access)}
      >
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden p-4">
          {approvalProps ? (
            <BoardBudgetApproval {...approvalProps} />
          ) : (
            <OrdersPanel
              data={{ total: 0, spent: 0, departments: [] }}
              mode="treasurer"
              teamOrganizations={committeesWithDepartments}
              userName={user.name}
            />
          )}
        </main>
      </OwnerDashboardFrame>
    </DashboardDataProvider>
  );
}
