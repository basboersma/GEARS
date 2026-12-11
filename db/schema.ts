import { relations, sql } from "drizzle-orm";
import {
  boolean,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified")
    .$defaultFn(() => false)
    .notNull(),
  image: text("image"),
  createdAt: timestamp("created_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
  updatedAt: timestamp("updated_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
});

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at").notNull(),
  token: text("token").notNull().unique(),
  createdAt: timestamp("created_at").notNull(),
  updatedAt: timestamp("updated_at").notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  activeOrganizationId: text("active_organization_id"),
});

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at"),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at").notNull(),
  updatedAt: timestamp("updated_at").notNull(),
});

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").$defaultFn(
    () => /* @__PURE__ */ new Date()
  ),
  updatedAt: timestamp("updated_at").$defaultFn(
    () => /* @__PURE__ */ new Date()
  ),
});

export const organization = pgTable(
  "organization",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").unique(),
    logo: text("logo"),
    createdAt: timestamp("created_at").notNull(),
    metadata: text("metadata"),
    budget: numeric("budget", { precision: 12, scale: 2 })
      .notNull()
      .default("0"),
    driveFolderId: text("drive_folder_id"),
    driveMeetingsFolderId: text("drive_meetings_folder_id"),
  },
  (table) => [
    uniqueIndex("organization_name_lower_unique").on(sql`lower(${table.name})`),
  ]
);

export const organizationDepartment = pgTable("organization_department", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  createdAt: timestamp("created_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
});

export const organizationRelations = relations(organization, ({ many }) => ({
  members: many(member),
  departments: many(organizationDepartment),
}));

export const organizationDepartmentRelations = relations(
  organizationDepartment,
  ({ one }) => ({
    organization: one(organization, {
      fields: [organizationDepartment.organizationId],
      references: [organization.id],
    }),
  })
);

export type Organization = typeof organization.$inferSelect;

export const role = pgEnum("role", [
  "member",
  "sub_owner",
  "admin",
  "owner",
  "board",
  "sublead",
  "treasurer",
  "advisor",
  "kas",
]);

export const educationalInstitution = pgEnum("educational_institution", [
  "University of Groningen",
  "Hanze",
  "Guest",
]);

export const orderType = pgEnum("order_type", [
  "Hardware",
  "Electronic",
  "Software",
  "Social",
]);

export const orderUrgency = pgEnum("order_urgency", [
  "1 day",
  "2 days",
  "3 days",
  "7 days",
]);

export const orderRequestStatus = pgEnum("order_request_status", [
  "owner_review",
  "accepted",
  "declined",
  "pending",
  "draft",
]);

export const orderAcceptanceStatus = pgEnum("order_acceptance_status", [
  "neutral",
  "accepted",
  "denied",
]);

export const reimbursementStatus = pgEnum("reimbursement_status", [
  "not_requested",
  "pending",
  "successful",
  "failed",
]);

export const agendaCategory = pgEnum("agenda_category", [
  "meeting",
  "review",
  "task",
  "deadline",
  "break",
  "personal",
]);

export const agendaItemType = pgEnum("agenda_item_type", [
  "meeting",
  "event",
  "general_members_assembly",
]);

export const agendaVoteValue = pgEnum("agenda_vote_value", [
  "for",
  "against",
  "abstain",
]);

export const gmaMotionStatus = pgEnum("gma_motion_status", [
  "suggested",
  "pending",
  "active",
  "completed",
]);

export const gmaVoteValue = pgEnum("gma_vote_value", [
  "for",
  "against",
  "abstain",
]);

export const boardPosition = pgEnum("board_position", [
  "Chair",
  "Secretary",
  "Extern",
  "Treasurer",
  "PR",
  "Intern",
]);

export type Role = (typeof role.enumValues)[number];

export const member = pgTable(
  "member",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: role("role").default("member").notNull(),
    password: text("password"),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [
    unique("member_organization_user_unique").on(
      table.organizationId,
      table.userId
    ),
  ]
);

export const studentProfile = pgTable("student_profile", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  firstName: text("first_name").notNull(),
  surname: text("surname").notNull(),
  studentNumber: text("student_number").notNull(),
  educationalInstitution: educationalInstitution(
    "educational_institution"
  ).notNull(),
  study: text("study").notNull(),
  ibanNumber: text("iban_number").notNull(),
  gender: text("gender"),
  nationality: text("nationality"),
  fieldsFilled: boolean("fields_filled")
    .$defaultFn(() => false)
    .notNull(),
  paid: boolean("paid")
    .$defaultFn(() => false)
    .notNull(),
  finalisationTime: timestamp("finalisation_time"),
  inormationProcessingConsent: boolean("inormation_processing_consent")
    .$defaultFn(() => false)
    .notNull(),
  createdAt: timestamp("created_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
  updatedAt: timestamp("updated_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
});

export const memberRelations = relations(member, ({ one }) => ({
  organization: one(organization, {
    fields: [member.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [member.userId],
    references: [user.id],
  }),
}));

export const board = pgTable(
  "board",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => member.id, { onDelete: "cascade" }),
    position: boardPosition("position").notNull(),
    createdAt: timestamp("created_at")
      .$defaultFn(() => /* @__PURE__ */ new Date())
      .notNull(),
    updatedAt: timestamp("updated_at")
      .$defaultFn(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [
    unique("board_organization_position_unique").on(
      table.organizationId,
      table.position
    ),
    unique("board_organization_member_unique").on(
      table.organizationId,
      table.memberId
    ),
  ]
);

export const boardRelations = relations(board, ({ one }) => ({
  organization: one(organization, {
    fields: [board.organizationId],
    references: [organization.id],
  }),
  member: one(member, {
    fields: [board.memberId],
    references: [member.id],
  }),
}));

export const boardDecision = pgTable(
  "board_decision",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => member.id, { onDelete: "cascade" }),
    approval: boolean("approval").notNull().default(true),
    createdAt: timestamp("created_at")
      .$defaultFn(() => /* @__PURE__ */ new Date())
      .notNull(),
    updatedAt: timestamp("updated_at")
      .$defaultFn(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [
    unique("board_decision_organization_member_unique").on(
      table.organizationId,
      table.memberId
    ),
  ]
);

export const boardPermissionRequest = pgTable("board_permission_request", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  requestedByUserId: text("requested_by_user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  action: text("action").notNull(),
  target: text("target").notNull(),
  status: text("status").notNull().default("pending"),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").notNull(),
  updatedAt: timestamp("updated_at").notNull(),
});

export const boardPermissionVote = pgTable(
  "board_permission_vote",
  {
    id: text("id").primaryKey(),
    requestId: text("request_id")
      .notNull()
      .references(() => boardPermissionRequest.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => member.id, { onDelete: "cascade" }),
    decision: text("decision").notNull().default("approved"),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [unique().on(table.requestId, table.memberId)]
);

export const team = pgTable(
  "team",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    departmentId: text("department_id").references(
      () => organizationDepartment.id,
      { onDelete: "cascade" }
    ),
    memberId: text("member_id")
      .notNull()
      .references(() => member.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at")
      .$defaultFn(() => /* @__PURE__ */ new Date())
      .notNull(),
    updatedAt: timestamp("updated_at")
      .$defaultFn(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [
    unique("team_department_member_unique").on(
      table.departmentId,
      table.memberId
    ),
  ]
);

export const teamRelations = relations(team, ({ one }) => ({
  organization: one(organization, {
    fields: [team.organizationId],
    references: [organization.id],
  }),
  department: one(organizationDepartment, {
    fields: [team.departmentId],
    references: [organizationDepartment.id],
  }),
  member: one(member, {
    fields: [team.memberId],
    references: [member.id],
  }),
}));

export const teamHistory = pgTable("team_history", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  snapshotAt: timestamp("snapshot_at").notNull(),
  departmentId: text("department_id").references(
    () => organizationDepartment.id,
    { onDelete: "cascade" }
  ),
  memberId: text("member_id").notNull(),
  removed: boolean("removed").notNull().default(false),
});

export const boardHistory = pgTable("board_history", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  snapshotAt: timestamp("snapshot_at").notNull(),
  memberId: text("member_id").notNull(),
  position: boardPosition("position").notNull(),
  removed: boolean("removed").notNull().default(false),
});

export type Member = typeof member.$inferSelect & {
  user: typeof user.$inferSelect;
};

export type User = typeof user.$inferSelect;

export const invitation = pgTable("invitation", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  role: text("role"),
  status: text("status").default("pending").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  inviterId: text("inviter_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  // JSON-stringified array of organizationDepartment ids to join on acceptance.
  departmentIds: text("department_ids"),
  boardPosition: boardPosition("board_position"),
});

// Invites an EXISTING org member into additional department(s) via an emailed link.
export const departmentInvitation = pgTable("department_invitation", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  memberId: text("member_id")
    .notNull()
    .references(() => member.id, { onDelete: "cascade" }),
  departmentIds: text("department_ids").notNull(),
  status: text("status").default("pending").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  inviterId: text("inviter_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
});

export const orderRequest = pgTable("order_request", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  submittedBy: text("submitted_by").default("").notNull(),
  approvedBy: text("approved_by").default("").notNull(),
  department: text("department").notNull(),
  orderName: text("order_name").default("Untitled order").notNull(),
  description: text("description").notNull(),
  link: text("link").default("").notNull(),
  pricePerPiece: numeric("price_per_piece").notNull(),
  amount: integer("amount").notNull(),
  typeOfOrder: orderType("type_of_order").notNull(),
  urgency: orderUrgency("urgency").notNull(),
  comments: varchar("comments", { length: 200 }).notNull(),
  additionalCosts: numeric("additional_costs").notNull(),
  totalCosts: numeric("total_costs").notNull(),
  orderedDate: timestamp("ordered_date")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
  photoAdded: boolean("photo_added").default(false).notNull(),
  invoiceAdded: boolean("invoice_added").default(false).notNull(),
  delivered: boolean("delivered").default(false).notNull(),
  ordered: boolean("ordered").default(false).notNull(),
  finalized: boolean("finalized").default(false).notNull(),
  state: text("state").default("Functional").notNull(),
  status: orderRequestStatus("status").default("pending").notNull(),
  photoNeeded: boolean("photo_needed").default(false).notNull(),
  photoUploaded: boolean("photo_uploaded").default(false).notNull(),
  canceled: boolean("canceled").default(false).notNull(),
  accepted: orderAcceptanceStatus("accepted").default("neutral").notNull(),
  recurring: boolean("recurring").default(false).notNull(),
  recurringQuantity: integer("recurring_quantity"),
  recurringUnit: text("recurring_unit"),
  recurringEndAt: timestamp("recurring_end_at"),
  reimbursementStatus: reimbursementStatus("reimbursement_status")
    .default("not_requested")
    .notNull(),
  groupedId: text("grouped_id"),
  createdAt: timestamp("created_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
  updatedAt: timestamp("updated_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
});

export const reimbursementRequest = pgTable("reimbursement_request", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  orderName: text("order_name").notNull().default(""),
  name: text("name").notNull(),
  department: text("department").notNull().default(""),
  submittedBy: text("submitted_by").notNull(),
  link: text("link").notNull().default(""),
  pricePerPiece: numeric("price_per_piece").notNull(),
  quantity: integer("quantity").notNull(),
  orderType: text("order_type").notNull(),
  urgency: text("urgency").notNull(),
  comments: varchar("comments", { length: 200 }).notNull().default(""),
  status: text("status").notNull().default("pending"),
  denyComment: text("deny_comment"),
  paymentComment: text("payment_comment"),
  createdAt: timestamp("created_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
  updatedAt: timestamp("updated_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
});

export const treasurerPaymentReconciliation = pgTable(
  "treasurer_payment_reconciliation",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    filename: text("filename").notNull(),
    transactions: jsonb("transactions")
      .$type<
        {
          id: string;
          date: string;
          amount: number;
          counterparty: string;
          counterpartyIban: string;
          description: string;
          reference: string;
          attachmentLinks?: { label: string; url: string }[];
          invoiceCommittee?: {
            organizationId: string;
            organizationName: string;
            department: string;
          };
          membershipFee?: {
            memberId: string;
            memberName: string;
            organizationId: string;
            organizationName: string;
            department: string;
          };
        }[]
      >()
      .notNull(),
    matches: jsonb("matches").$type<Record<string, string[]>>().notNull(),
    updatedAt: timestamp("updated_at")
      .$defaultFn(() => /* @__PURE__ */ new Date())
      .notNull(),
  }
);

export const treasurerPaymentTransaction = pgTable(
  "treasurer_payment_transaction",
  {
    id: text("id").primaryKey(),
    transaction: jsonb("transaction")
      .$type<{
        id: string;
        date: string;
        amount: number;
        counterparty: string;
        counterpartyIban: string;
        description: string;
        reference: string;
        attachmentLinks?: { label: string; url: string }[];
        invoiceCommittee?: {
          organizationId: string;
          organizationName: string;
          department: string;
        };
        membershipFee?: {
          memberId: string;
          memberName: string;
          organizationId: string;
          organizationName: string;
          department: string;
        };
      }>()
      .notNull(),
    createdAt: timestamp("created_at")
      .$defaultFn(() => /* @__PURE__ */ new Date())
      .notNull(),
  }
);

export const agendaEvent = pgTable("agenda_event", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  createdByUserId: text("created_by_user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  start: text("start").notNull(),
  end: text("end").notNull(),
  title: text("title").notNull(),
  itemType: agendaItemType("item_type").default("event").notNull(),
  isDeadline: boolean("is_deadline").default(false).notNull(),
  allowVoting: boolean("allow_voting").default(false).notNull(),
  category: agendaCategory("category").default("meeting").notNull(),
  description: text("description").notNull(),
  location: text("location"),
  attendees: text("attendees"),
  isMeeting: boolean("is_meeting").default(true).notNull(),
  minutes: text("minutes"),
  minutesSummary: text("minutes_summary"),
  minutesDecisions: text("minutes_decisions"),
  minutesActions: text("minutes_actions"),
  createdAt: timestamp("created_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
  updatedAt: timestamp("updated_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
});

export const agendaDiscussionPoint = pgTable("agenda_discussion_point", {
  id: text("id").primaryKey(),
  eventId: text("event_id")
    .notNull()
    .references(() => agendaEvent.id, { onDelete: "cascade" }),
  position: integer("position").default(0).notNull(),
  topic: text("topic").notNull(),
  notes: text("notes"),
  votePrompt: text("vote_prompt"),
  votingEnabled: boolean("voting_enabled").default(false).notNull(),
  createdAt: timestamp("created_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
  updatedAt: timestamp("updated_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
});

export const agendaDiscussionPointVote = pgTable(
  "agenda_discussion_point_vote",
  {
    id: text("id").primaryKey(),
    discussionPointId: text("discussion_point_id")
      .notNull()
      .references(() => agendaDiscussionPoint.id, { onDelete: "cascade" }),
    eventId: text("event_id")
      .notNull()
      .references(() => agendaEvent.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    value: agendaVoteValue("value").notNull(),
    createdAt: timestamp("created_at")
      .$defaultFn(() => /* @__PURE__ */ new Date())
      .notNull(),
    updatedAt: timestamp("updated_at")
      .$defaultFn(() => /* @__PURE__ */ new Date())
      .notNull(),
  }
);

export const gmaSession = pgTable("gma_session", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  createdByUserId: text("created_by_user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  startDate: text("start_date").notNull(),
  startTime: text("start_time").notNull(),
  endTime: text("end_time").notNull(),
  status: text("status").notNull().default("active"),
  createdAt: timestamp("created_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
  updatedAt: timestamp("updated_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
});

export const gmaPresence = pgTable(
  "gma_presence",
  {
    sessionId: text("session_id")
      .notNull()
      .references(() => gmaSession.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    lastSeenAt: timestamp("last_seen_at").notNull(),
  },
  (table) => [unique().on(table.sessionId, table.userId)]
);

export const gmaMotion = pgTable("gma_motion", {
  id: text("id").primaryKey(),
  sessionId: text("session_id")
    .notNull()
    .references(() => gmaSession.id, { onDelete: "cascade" }),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  authorId: text("author_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  text: text("text").notNull().default(""),
  status: gmaMotionStatus("status").notNull().default("suggested"),
  timerSeconds: integer("timer_seconds").notNull().default(300),
  timerStartedAt: timestamp("timer_started_at"),
  timerPaused: boolean("timer_paused").notNull().default(true),
  createdAt: timestamp("created_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
  updatedAt: timestamp("updated_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
});

export const gmaMotionVote = pgTable(
  "gma_motion_vote",
  {
    id: text("id").primaryKey(),
    motionId: text("motion_id")
      .notNull()
      .references(() => gmaMotion.id, { onDelete: "cascade" }),
    sessionId: text("session_id")
      .notNull()
      .references(() => gmaSession.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    value: gmaVoteValue("value").notNull(),
    createdAt: timestamp("created_at")
      .$defaultFn(() => /* @__PURE__ */ new Date())
      .notNull(),
    updatedAt: timestamp("updated_at")
      .$defaultFn(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [unique().on(table.motionId, table.userId)]
);

export const dashboardTodo = pgTable("dashboard_todo", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  createdByUserId: text("created_by_user_id").references(() => user.id, {
    onDelete: "set null",
  }),
  text: text("text").notNull(),
  description: text("description").notNull().default(""),
  done: boolean("done").notNull().default(false),
  color: text("color").notNull().default("#4f6ef7"),
  assignedMemberIds: text("assigned_member_ids").notNull().default("[]"),
  linkedFileIds: text("linked_file_ids").notNull().default("[]"),
  addToCalendar: boolean("add_to_calendar").notNull().default(false),
  calendarDate: text("calendar_date").notNull().default(""),
  dueDate: text("due_date"),
  subtasks: text("subtasks").notNull().default("[]"),
  createdAt: timestamp("created_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
  updatedAt: timestamp("updated_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
});

export const dashboardTodoAssignee = pgTable("dashboard_todo_assignee", {
  todoId: text("todo_id")
    .notNull()
    .references(() => dashboardTodo.id, { onDelete: "cascade" }),
  memberId: text("member_id")
    .notNull()
    .references(() => member.id, { onDelete: "cascade" }),
});

export const dashboardRoadmapItem = pgTable("dashboard_roadmap_item", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  department: text("department").notNull(),
  startDate: text("start_date").notNull(),
  endDate: text("end_date").notNull(),
  color: text("color").notNull(),
  progress: integer("progress").notNull().default(0),
  createdAt: timestamp("created_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
  updatedAt: timestamp("updated_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
});

export const dashboardFile = pgTable("dashboard_file", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  parentId: text("parent_id"),
  name: text("name").notNull(),
  kind: text("kind").notNull(),
  fileType: text("file_type"),
  size: text("size"),
  url: text("url"),
  modifiedAt: timestamp("modified_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
  createdAt: timestamp("created_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
});

export const dashboardNotification = pgTable("dashboard_notification", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
  type: text("type").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  link: text("link"),
  requestId: text("request_id"),
  expiresAt: timestamp("expires_at"),
  read: boolean("read").notNull().default(false),
  createdAt: timestamp("created_at")
    .$defaultFn(() => /* @__PURE__ */ new Date())
    .notNull(),
});

export const schema = {
  user,
  session,
  account,
  verification,
  organization,
  organizationDepartment,
  member,
  board,
  boardDecision,
  boardPermissionRequest,
  boardPermissionVote,
  invitation,
  departmentInvitation,
  orderRequest,
  reimbursementRequest,
  agendaEvent,
  agendaDiscussionPoint,
  agendaDiscussionPointVote,
  gmaSession,
  gmaPresence,
  gmaMotion,
  gmaMotionVote,
  dashboardTodo,
  dashboardTodoAssignee,
  dashboardRoadmapItem,
  dashboardFile,
  dashboardNotification,
  treasurerPaymentReconciliation,
  treasurerPaymentTransaction,
  studentProfile,
  team,
  organizationRelations,
  organizationDepartmentRelations,
  memberRelations,
  boardRelations,
  teamRelations,
  teamHistory,
  boardHistory,
};
