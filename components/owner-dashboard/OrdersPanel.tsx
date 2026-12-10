// biome-ignore-all assist/source/useSortedAttributes: Preserves the imported ordering dashboard JSX attribute order.
// biome-ignore-all lint: Preserves the imported ordering dashboard interaction and formatting conventions.
"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { BitJsonQrCode } from "./BitJsonQrCode";
import { useDashboardData } from "./dashboard-data-context";
import {
  PaymentReconciliation,
  type ReconciliationComponent,
} from "./payment-reconciliation";
import { type TeamOrganization, TeamsPanel } from "./teams-panel";
import type { BudgetData, Order } from "./types";

// ── Types ──────────────────────────────────────────────────────────────────────
type Tab =
  | "submit"
  | "overview"
  | "incoming"
  | "past"
  | "reconcile"
  | "additional-costs"
  | "teams"
  | "reimburse";
type OrderStatus =
  | "draft"
  | "owner_review"
  | "pending"
  | "ordered"
  | "arrived"
  | "action_needed"
  | "denied";
type ItemStatus = "pending" | "ordered" | "arrived" | "denied";
type Period = "1M" | "6M" | "1Y";

interface Reimbursement {
  id: string;
  organizationId?: string;
  orderName: string;
  name: string;
  department: string;
  submittedBy: string;
  submittedAt: string;
  monthLabel: string;
  link: string;
  pricePerPiece: number;
  quantity: number;
  orderType: string;
  urgency: string;
  comments: string;
  status: string;
  denyComment?: string | null;
  paymentComment?: string | null;
  invoiceFile: File | null;
  invoiceDataUrl: string | null;
  isPast: boolean;
  imageUrl?: string;
  imageFullUrl?: string;
  attachmentLinks?: { label: string; url: string }[];
  ibanNumber?: string;
}

const REIMBURSEMENT_GROUP_WINDOW_MS = 15 * 60 * 1000;

function groupIncomingReimbursements(
  reimbursements: Reimbursement[]
): Reimbursement[][] {
  const groups: Reimbursement[][] = [];
  const groupIndexes = new Map<string, number>();
  const sortedReimbursements = [...reimbursements].sort(
    (left, right) =>
      Date.parse(left.submittedAt) - Date.parse(right.submittedAt)
  );

  for (const reimbursement of sortedReimbursements) {
    const identity = [
      reimbursement.organizationId ?? "",
      reimbursement.submittedBy,
      reimbursement.orderName || reimbursement.name,
      reimbursement.department,
    ].join("\u0000");
    const timestamp = Date.parse(reimbursement.submittedAt);
    const previousIndex = groupIndexes.get(identity);
    const previousGroup =
      previousIndex === undefined ? undefined : groups[previousIndex];
    const previousItem = previousGroup?.[previousGroup.length - 1];
    const previousTimestamp = previousItem
      ? Date.parse(previousItem.submittedAt)
      : Number.NaN;

    if (
      previousGroup &&
      Number.isFinite(timestamp) &&
      timestamp - previousTimestamp <= REIMBURSEMENT_GROUP_WINDOW_MS
    ) {
      previousGroup.push(reimbursement);
    } else {
      groups.push([reimbursement]);
      groupIndexes.set(identity, groups.length - 1);
    }
  }

  return groups;
}

interface OrderItem {
  id: string;
  groupedId?: string | null;
  link: string;
  description: string;
  pricePerPiece: number;
  quantity: number;
  additionalCosts: number;
  orderType: string;
  urgency: string;
  comments: string;
  status: ItemStatus;
  requiresPhoto: boolean;
  requiresInvoice: boolean;
  photoUploaded: boolean;
  invoiceUploaded: boolean;
  invoiceAdded: boolean;
  attachmentLinks?: { label: string; url: string }[];
}
interface OrderRecord {
  id: string;
  organizationId?: string;
  name: string;
  department: string;
  submittedBy: string;
  submittedByRole?: string;
  organizationName?: string;
  approvedBy: string;
  submittedAt: string;
  monthLabel: string;
  status: OrderStatus;
  workflowStatus?: string;
  accepted?: "neutral" | "accepted" | "denied";
  canceled: boolean;
  additionalCosts: number;
  items: OrderItem[];
  isPast: boolean;
  isRecurring?: boolean;
  recurInterval?: string;
  recurEndDate?: string;
  recurPaused?: boolean;
  recurEnabled?: boolean;
}
interface FormRow {
  id: string;
  description: string;
  link: string;
  pricePerPiece: string;
  quantity: string;
  orderType: string;
  urgency: string;
  comments: string;
  recurTime?: string;
  recurTimescale?: string;
  recurEndDate?: string;
}
interface Draft {
  id: string;
  name: string;
  department: string;
  rows: FormRow[];
  approvedBy: string;
  submittedBy: string;
  savedAt: string;
  isRecurring?: boolean;
}

// ── Constants ──────────────────────────────────────────────────────────────────
const ORDER_TYPES = ["Hardware", "Electronic", "Software", "Social"] as const;
const URGENCIES = ["1 day", "2 days", "3 days", "7 days"] as const;
const PERIOD_MONTHS: Record<Period, number> = { "1M": 1, "6M": 6, "1Y": 12 };
const INIT_ROWS = 8;

const STATUS_COLOR: Record<OrderStatus, string> = {
  draft: "#9C8272",
  owner_review: "#FFD142",
  pending: "#FFD142",
  ordered: "#4f6ef7",
  arrived: "#10b981",
  action_needed: "#F0684D",
  denied: "#f43f5e",
};
const STATUS_LABEL: Record<OrderStatus, string> = {
  draft: "Draft",
  owner_review: "Incoming",
  pending: "Pending",
  ordered: "Ordered",
  arrived: "Arrived",
  action_needed: "Action Needed",
  denied: "Denied",
};
const ITEM_STATUS_COLOR: Record<ItemStatus, string> = {
  pending: "#FFD142",
  ordered: "#4f6ef7",
  arrived: "#10b981",
  denied: "#f43f5e",
};

// ── Helpers ────────────────────────────────────────────────────────────────────
const fmt = (n: number) =>
  `€${n.toLocaleString("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const calcTotal = (items: Array<{ pricePerPiece: number; quantity: number }>) =>
  items.reduce(
    (s, i) =>
      s +
      i.pricePerPiece * i.quantity +
      ("additionalCosts" in i ? Number(i.additionalCosts) || 0 : 0),
    0
  );
const rowsTotal = (rows: FormRow[]) =>
  rows.reduce(
    (s, r) =>
      s + (parseFloat(r.pricePerPiece) || 0) * (parseInt(r.quantity) || 0),
    0
  );
const mkRow = (): FormRow => ({
  id: crypto.randomUUID(),
  description: "",
  link: "",
  pricePerPiece: "",
  quantity: "",
  orderType: "",
  urgency: "",
  comments: "",
  recurTime: "",
  recurTimescale: "Days",
  recurEndDate: "",
});
const rowHasContent = (r: FormRow) =>
  !!(
    r.link ||
    r.description ||
    r.pricePerPiece ||
    r.quantity ||
    r.orderType ||
    r.urgency ||
    r.comments
  );

function matchesSearch(order: OrderRecord, q: string): boolean {
  if (!q.trim()) return true;
  const lq = q.toLowerCase();
  return (
    order.name.toLowerCase().includes(lq) ||
    order.department.toLowerCase().includes(lq) ||
    order.submittedBy.toLowerCase().includes(lq) ||
    order.items.some(
      (i) =>
        i.description.toLowerCase().includes(lq) ||
        i.orderType.toLowerCase().includes(lq)
    )
  );
}

function isFutureScheduledOrder(order: OrderRecord): boolean {
  return (
    Boolean(order.isRecurring) &&
    new Date(order.submittedAt).getTime() > Date.now()
  );
}

function hasRecurringEnded(order: Order): boolean {
  if (!order.recurring || !order.recurringEndAt) {
    return false;
  }
  const endOfDay = new Date(order.recurringEndAt);
  endOfDay.setUTCHours(23, 59, 59, 999);
  return Date.now() > endOfDay.getTime();
}

const monthLabel = (date: string): string => {
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toLocaleString("en-GB", { month: "short" });
};

const orderStatus = (order: Order): OrderStatus => {
  if (order.status === "draft") return "draft";
  if (order.status === "owner_review") return "owner_review";
  if (
    order.canceled ||
    order.status === "declined" ||
    order.accepted === "denied"
  )
    return "denied";
  if (order.finalized) return "arrived";
  if (order.ordered || order.accepted === "accepted") return "ordered";
  return "pending";
};

const itemStatus = (order: Order): ItemStatus => {
  const status = orderStatus(order);
  return status === "action_needed" ||
    status === "draft" ||
    status === "owner_review"
    ? "pending"
    : status;
};

const toOrderRecord = (order: Order): OrderRecord => ({
  id: order.id,
  organizationId: order.organizationId,
  name: order.title,
  department: order.department,
  submittedBy: order.submittedBy ?? "",
  submittedByRole: order.submittedByRole,
  organizationName: order.organizationName,
  approvedBy: order.approvedBy ?? "",
  submittedAt: order.date,
  monthLabel: monthLabel(order.date),
  status: orderStatus(order),
  workflowStatus: order.status,
  accepted: order.accepted,
  canceled: Boolean(order.canceled),
  additionalCosts:
    order.additionalCosts ??
    order.items.reduce((sum, item) => sum + (item.additionalCosts ?? 0), 0),
  isPast: Boolean(
    order.finalized ||
      hasRecurringEnded(order) ||
      order.canceled ||
      order.status === "declined" ||
      order.accepted === "denied"
  ),
  isRecurring: order.recurring,
  recurInterval:
    order.recurringQuantity && order.recurringUnit
      ? `${order.recurringQuantity} ${order.recurringUnit}`
      : undefined,
  recurEndDate: order.recurringEndAt ?? undefined,
  items: order.items.map((item, index) => ({
    id: item.id ?? `${order.id}-${index}`,
    groupedId: item.groupedId,
    link: item.link ?? "",
    description: item.description ?? item.name,
    pricePerPiece: item.price,
    quantity: item.qty,
    additionalCosts: item.additionalCosts ?? 0,
    orderType: item.orderType ?? "",
    urgency: item.urgency ?? "",
    comments: item.comments ?? "",
    status: itemStatus(order),
    requiresPhoto: Boolean(item.photoNeeded),
    requiresInvoice: true,
    photoUploaded: Boolean(item.photoUploaded),
    invoiceUploaded: Boolean(item.invoiceAdded),
    invoiceAdded: Boolean(item.invoiceAdded),
  })),
});

// ── Field styles ───────────────────────────────────────────────────────────────
const fieldCls =
  "h-8 w-full rounded border border-[#3D3330] bg-[#1A1919] px-2 text-[11px] text-[#FFEDD1] outline-none transition-colors placeholder:text-[#4A3F38] focus:border-[#FFD142]/60 focus:ring-1 focus:ring-[#FFD142]/20";
const selectCls = `${fieldCls} cursor-pointer appearance-none bg-[url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%237A6555' stroke-width='1.5'%3E%3Cpath d='M4 6.5 8 10.5l4-4'/%3E%3C/svg%3E")] bg-[length:12px_12px] bg-[position:right_0.4rem_center] bg-no-repeat pr-6`;

// ── Smooth path ────────────────────────────────────────────────────────────────
function smoothPath(pts: { x: number; y: number }[]): string {
  if (pts.length < 2) return "";
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1],
      curr = pts[i];
    const cpx = (prev.x + curr.x) / 2;
    d += ` C ${cpx} ${prev.y} ${cpx} ${curr.y} ${curr.x} ${curr.y}`;
  }
  return d;
}

// ── Budget Bar ─────────────────────────────────────────────────────────────────
function BudgetBar({
  data,
  orderAmount,
  recurringAmount,
  showOrder,
}: {
  data: BudgetData;
  orderAmount: number;
  recurringAmount: number;
  showOrder: boolean;
}) {
  const spentPct = Math.min((data.spent / data.total) * 100, 100);
  const rem = 100 - spentPct;
  const orderPct = showOrder
    ? Math.min((orderAmount / data.total) * 100, rem)
    : 0;
  const recurPct = Math.min(
    (recurringAmount / data.total) * 100,
    rem - orderPct
  );

  return (
    <div className="shrink-0 flex items-center gap-3 px-4 py-2.5 rounded-2xl border border-[#3D3330] bg-[#232120]">
      <span className="text-xs font-bold text-[#FFEDD1] shrink-0">
        Budget {new Date().getFullYear()}
      </span>
      <div className="relative flex-1 h-1.5 rounded-full bg-[#3D3330] overflow-hidden">
        <div
          className="absolute inset-y-0 left-0"
          style={{ width: `${spentPct}%`, background: "#F0684D" }}
        />
        {showOrder && orderAmount > 0 && (
          <div
            className="absolute inset-y-0"
            style={{
              left: `${spentPct}%`,
              width: `${orderPct}%`,
              background: "#FFD142",
            }}
          />
        )}
        {recurringAmount > 0 && (
          <div
            className="absolute inset-y-0"
            style={{
              left: `${spentPct + orderPct}%`,
              width: `${recurPct}%`,
              background: "#8b5cf6",
              opacity: 0.8,
            }}
          />
        )}
      </div>
      <span className="text-xs text-[#C4A882] shrink-0 flex items-center gap-1 flex-wrap justify-end">
        {fmt(data.spent)}
        {showOrder && orderAmount > 0 && (
          <span className="text-[#FFD142]">+{fmt(orderAmount)}</span>
        )}
        {recurringAmount > 0 && (
          <span className="text-[#8b5cf6]">+{fmt(recurringAmount)}</span>
        )}
        <span>/ {fmt(data.total)}</span>
      </span>
    </div>
  );
}

// ── Spending Chart (scrollable) ────────────────────────────────────────────────
function SpendingChart({
  name,
  color,
  monthlySpend,
  pendingByMonth,
  recurringByMonth,
  onPointClick,
  filteredOrdersForMonth,
  title,
  period,
  onPeriodChange,
  searchQuery,
  onSearchChange,
  organizationOptions,
  selectedOrganization,
  onOrganizationChange,
}: {
  name: string;
  color: string;
  monthlySpend: Record<
    string,
    { month: string; budget: number; spent: number }[]
  >;
  pendingByMonth?: Record<string, number>;
  recurringByMonth?: Record<string, number>;
  onPointClick: (month: string) => void;
  filteredOrdersForMonth: (month: string) => OrderRecord[];
  title: string;
  period: Period;
  onPeriodChange: (p: Period) => void;
  searchQuery?: string;
  onSearchChange?: (q: string) => void;
  organizationOptions?: { id: string; name: string }[];
  selectedOrganization?: string;
  onOrganizationChange?: (id: string) => void;
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const allData = monthlySpend[name] ?? monthlySpend.Total ?? [];
  const data = allData.slice(-PERIOD_MONTHS[period]);

  const pendingAmt = data.map((d) => pendingByMonth?.[d.month] ?? 0);
  const recurAmt = data.map((d) => recurringByMonth?.[d.month] ?? 0);
  const maxY =
    Math.max(
      ...data.map((d, i) =>
        Math.max(d.budget, d.spent, d.spent + pendingAmt[i], recurAmt[i])
      )
    ) * 1.2 || 1;

  const PT_W = 90; // pixels per slot — full width = 24 slots regardless of period
  const H = 110;
  const PAD = { l: 42, r: 24, t: 14, b: 28 };
  const W = PAD.l + 24 * PT_W + PAD.r; // always the 24-month canvas width
  const iW = W - PAD.l - PAD.r;
  const iH = H - PAD.t - PAD.b;

  // Spread N points proportionally across the full canvas width
  const toX = (i: number) =>
    PAD.l + (data.length > 1 ? (i / (data.length - 1)) * iW : iW / 2);
  const toY = (v: number) => PAD.t + iH - (v / maxY) * iH;

  const budgetPts = data.map((d, i) => ({ x: toX(i), y: toY(d.budget) }));
  const spentPts = data.map((d, i) => ({ x: toX(i), y: toY(d.spent) }));
  const pendingPts = data.map((d, i) => ({
    x: toX(i),
    y: toY(d.spent + pendingAmt[i]),
  }));
  const recurPts = data.map((d, i) => ({
    x: toX(i),
    y: toY(recurAmt[i]),
  }));

  const area = (pts: { x: number; y: number }[]) =>
    pts.length > 1
      ? `${smoothPath(pts)} L ${pts[pts.length - 1].x} ${PAD.t + iH} L ${pts[0].x} ${PAD.t + iH} Z`
      : "";

  const hasPending = pendingAmt.some((a) => a > 0);
  const hasRecur = recurAmt.some((a) => a > 0);
  const hoveredOrders =
    hoveredIdx !== null ? filteredOrdersForMonth(data[hoveredIdx].month) : [];

  // Months that have matching filtered orders (highlight)
  const matchedMonths = new Set(
    data.map((d) => d.month).filter((m) => filteredOrdersForMonth(m).length > 0)
  );

  return (
    <div>
      {/* Header */}
      <div className="flex items-center justify-between mb-2 gap-2 flex-wrap">
        <div className="flex items-center gap-3">
          <span className="text-[10px] font-semibold text-[#C4A882] uppercase tracking-wider">
            {title}
          </span>
          <div className="flex items-center gap-2 text-[8px] text-[#7A6555]">
            <span className="flex items-center gap-1">
              <svg width="12" height="2">
                <line
                  x1="0"
                  y1="1"
                  x2="12"
                  y2="1"
                  stroke={color}
                  strokeWidth="1.5"
                  strokeDasharray="3,2"
                />
              </svg>
              Budget
            </span>
            <span className="flex items-center gap-1">
              <svg width="12" height="2">
                <line
                  x1="0"
                  y1="1"
                  x2="12"
                  y2="1"
                  stroke={color}
                  strokeWidth="1.5"
                />
              </svg>
              Spent
            </span>
            {hasPending && (
              <span className="flex items-center gap-1">
                <svg width="12" height="2">
                  <line
                    x1="0"
                    y1="1"
                    x2="12"
                    y2="1"
                    stroke="#FFD142"
                    strokeWidth="1.5"
                  />
                </svg>
                Pending
              </span>
            )}
            {hasRecur && (
              <span className="flex items-center gap-1">
                <svg width="12" height="2">
                  <line
                    x1="0"
                    y1="1"
                    x2="12"
                    y2="1"
                    stroke="#8b5cf6"
                    strokeWidth="1.5"
                  />
                </svg>
                Recurring
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {organizationOptions && onOrganizationChange && (
            <select
              className="h-7 max-w-44 rounded border border-[#3D3330] bg-[#1A1919] px-2 text-[10px] text-[#FFEDD1] outline-none focus:border-[#FFD142]/60"
              value={selectedOrganization}
              onChange={(event) => onOrganizationChange(event.target.value)}
            >
              <option value="all">All Organisations</option>
              {organizationOptions.map((organization) => (
                <option key={organization.id} value={organization.id}>
                  {organization.name}
                </option>
              ))}
            </select>
          )}
          {onSearchChange !== undefined && (
            <div className="relative">
              <svg
                className="absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none"
                width="10"
                height="10"
                viewBox="0 0 10 10"
                fill="none"
              >
                <circle
                  cx="4"
                  cy="4"
                  r="3"
                  stroke="#7A6555"
                  strokeWidth="1.2"
                />
                <line
                  x1="6.5"
                  y1="6.5"
                  x2="9"
                  y2="9"
                  stroke="#7A6555"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                />
              </svg>
              <input
                className="h-7 w-48 rounded border border-[#3D3330] bg-[#1A1919] pl-6 pr-2.5 text-[10px] text-[#FFEDD1] outline-none transition-colors placeholder:text-[#4A3F38] focus:border-[#FFD142]/60 focus:ring-1 focus:ring-[#FFD142]/20"
                placeholder="Search orders, departments…"
                value={searchQuery ?? ""}
                onChange={(e) => onSearchChange(e.target.value)}
              />
              {searchQuery && (
                <button
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[#7A6555] hover:text-[#F0684D] transition-colors text-[9px]"
                  onClick={() => onSearchChange("")}
                >
                  ✕
                </button>
              )}
            </div>
          )}
          <div className="flex items-center gap-0.5">
            {(["1M", "6M", "1Y"] as Period[]).map((p) => (
              <button
                key={p}
                onClick={() => onPeriodChange(p)}
                className={`px-1.5 py-0.5 rounded text-[8px] font-semibold transition-colors ${period === p ? "bg-[#3D3330] text-[#FFEDD1]" : "text-[#7A6555] hover:text-[#C4A882]"}`}
              >
                {p}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Scrollable chart */}
      <div
        className="overflow-x-auto"
        style={{
          scrollbarWidth: "thin",
          scrollbarColor: "#3D3330 transparent",
        }}
        onMouseLeave={() => setHoveredIdx(null)}
      >
        <div className="relative" style={{ width: W, height: H }}>
          <svg width={W} height={H} style={{ display: "block" }}>
            <defs>
              <linearGradient
                id={`ga-${name.replace(/\s/g, "")}`}
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                <stop offset="0%" stopColor={color} stopOpacity="0.22" />
                <stop offset="100%" stopColor={color} stopOpacity="0.02" />
              </linearGradient>
              <linearGradient
                id={`gp-${name.replace(/\s/g, "")}`}
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                <stop offset="0%" stopColor="#FFD142" stopOpacity="0.16" />
                <stop offset="100%" stopColor="#FFD142" stopOpacity="0.02" />
              </linearGradient>
              <linearGradient
                id={`gr-${name.replace(/\s/g, "")}`}
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                <stop offset="0%" stopColor="#8b5cf6" stopOpacity="0.16" />
                <stop offset="100%" stopColor="#8b5cf6" stopOpacity="0.02" />
              </linearGradient>
            </defs>

            {/* Grid lines */}
            {[0, 0.25, 0.5, 0.75, 1].map((f) => {
              const y = PAD.t + iH * (1 - f);
              const val = Math.round(maxY * f);
              return (
                <g key={f}>
                  <line
                    x1={PAD.l}
                    x2={W - PAD.r}
                    y1={y}
                    y2={y}
                    stroke="#3D3330"
                    strokeWidth={0.5}
                  />
                  <text
                    x={PAD.l - 4}
                    y={y + 3}
                    textAnchor="end"
                    fontSize={8}
                    fill="#7A6555"
                  >
                    {val >= 1000 ? `${(val / 1000).toFixed(0)}k` : val}
                  </text>
                </g>
              );
            })}

            {/* Month highlight for search matches */}
            {searchQuery &&
              data.map(
                (d, i) =>
                  matchedMonths.has(d.month) && (
                    <rect
                      key={i}
                      x={toX(i) - PT_W / 2}
                      y={PAD.t}
                      width={PT_W}
                      height={iH}
                      fill="#FFD142"
                      fillOpacity={0.04}
                      rx={2}
                    />
                  )
              )}

            {/* Areas */}
            {hasRecur && (
              <path
                d={area(recurPts)}
                fill={`url(#gr-${name.replace(/\s/g, "")})`}
              />
            )}
            {hasPending && (
              <path
                d={area(pendingPts)}
                fill={`url(#gp-${name.replace(/\s/g, "")})`}
              />
            )}
            <path
              d={area(spentPts)}
              fill={`url(#ga-${name.replace(/\s/g, "")})`}
            />

            {/* Lines */}
            {budgetPts.length > 1 && (
              <path
                d={smoothPath(budgetPts)}
                fill="none"
                stroke={color}
                strokeWidth={1}
                strokeDasharray="4,3"
                strokeOpacity={0.5}
              />
            )}
            {spentPts.length > 1 && (
              <path
                d={smoothPath(spentPts)}
                fill="none"
                stroke={color}
                strokeWidth={1.5}
              />
            )}
            {hasPending && pendingPts.length > 1 && (
              <path
                d={smoothPath(pendingPts)}
                fill="none"
                stroke="#FFD142"
                strokeWidth={1}
                strokeDasharray="3,2"
                strokeOpacity={0.8}
              />
            )}
            {hasRecur && recurPts.length > 1 && (
              <path
                d={smoothPath(recurPts)}
                fill="none"
                stroke="#8b5cf6"
                strokeWidth={1}
                strokeDasharray="2,2"
                strokeOpacity={0.7}
              />
            )}

            {/* Points + hit areas */}
            {data.map((d, i) => {
              const hasMatch = searchQuery ? matchedMonths.has(d.month) : false;
              return (
                <g key={i}>
                  <rect
                    x={toX(i) - PT_W / 2}
                    y={0}
                    width={PT_W}
                    height={H}
                    fill="transparent"
                    className="cursor-pointer"
                    onMouseEnter={() => setHoveredIdx(i)}
                    onClick={() => onPointClick(d.month)}
                  />
                  <circle
                    cx={toX(i)}
                    cy={spentPts[i].y}
                    r={hoveredIdx === i ? 5 : hasMatch ? 4 : 2.5}
                    fill={hasMatch ? "#FFD142" : color}
                    className="pointer-events-none transition-all"
                  />
                  {pendingAmt[i] > 0 && (
                    <circle
                      cx={toX(i)}
                      cy={pendingPts[i].y}
                      r={hoveredIdx === i ? 3.5 : 2}
                      fill="#FFD142"
                      className="pointer-events-none"
                    />
                  )}
                  {recurAmt[i] > 0 && (
                    <circle
                      cx={toX(i)}
                      cy={recurPts[i].y}
                      r={hoveredIdx === i ? 3 : 1.5}
                      fill="#8b5cf6"
                      className="pointer-events-none"
                    />
                  )}
                  <text
                    x={toX(i)}
                    y={H - 8}
                    textAnchor="middle"
                    fontSize={8}
                    fill={hasMatch ? "#FFD142" : "#7A6555"}
                  >
                    {d.month}
                  </text>
                </g>
              );
            })}
          </svg>

          {/* Tooltip */}
          {hoveredIdx !== null && (
            <div
              className="absolute pointer-events-none z-20"
              style={{
                left: toX(hoveredIdx),
                top: 0,
                transform: "translateX(-50%)",
              }}
            >
              <div className="bg-[#2A2724] border border-[#3D3330] rounded-lg px-2.5 py-2 shadow-xl text-[10px] whitespace-nowrap mt-1">
                {hoveredOrders.length > 0 ? (
                  hoveredOrders.map((o) => (
                    <div key={o.id} className="text-[#FFEDD1] leading-snug">
                      {o.name} —{" "}
                      <span className="font-mono text-[#FFD142]">
                        {fmt(calcTotal(o.items))}
                      </span>
                    </div>
                  ))
                ) : (
                  <div className="text-[#FFEDD1]">
                    {data[hoveredIdx].month}: {fmt(data[hoveredIdx].spent)}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Meta fields ────────────────────────────────────────────────────────────────
function MetaFields({
  approvedBy,
  submittedBy,
  onSubmittedByChange,
  submittedByReadOnly,
}: {
  approvedBy: string;
  submittedBy: string;
  onSubmittedByChange?: (v: string) => void;
  submittedByReadOnly?: boolean;
}) {
  return (
    <div className="flex flex-col items-end gap-1 shrink-0">
      <div className="flex items-center gap-2">
        <span className="font-mono text-[8.5px] text-[#7A6555] uppercase tracking-wider whitespace-nowrap">
          Approved by
        </span>
        <span className="h-6 w-40 rounded border border-[#3D3330] bg-[#1A1919] px-2 py-1 text-right text-[10px] text-[#FFEDD1] truncate">
          {approvedBy || "—"}
        </span>
      </div>
      <div className="flex items-center gap-2">
        <span className="font-mono text-[8.5px] text-[#7A6555] uppercase tracking-wider whitespace-nowrap">
          Submitted by
        </span>
        {submittedByReadOnly ? (
          <span className="text-[10px] text-[#C4A882] font-medium w-40 text-right truncate">
            {submittedBy || "—"}
          </span>
        ) : (
          <input
            className="h-6 w-40 rounded border border-[#3D3330] bg-[#1A1919] px-2 text-[10px] text-[#FFEDD1] outline-none transition-colors focus:border-[#FFD142]/60 placeholder:text-[#4A3F38]"
            placeholder="Your name"
            value={submittedBy}
            onChange={(e) => onSubmittedByChange?.(e.target.value)}
          />
        )}
      </div>
    </div>
  );
}

// ── Order Form ─────────────────────────────────────────────────────────────────
const FORM_GRID =
  "grid grid-cols-[1.75rem_minmax(9rem,1.25fr)_minmax(9rem,1.25fr)_4.5rem_3.5rem_6.5rem_5.5rem_minmax(7rem,1fr)] gap-1.5";
const INCOMING_FORM_GRID =
  "grid grid-cols-[1.75rem_1.25rem_minmax(9rem,1.25fr)_minmax(9rem,1.25fr)_4.5rem_3.5rem_6.5rem_5.5rem_minmax(7rem,1fr)_4rem] gap-1.5";

function OrderForm({
  onTotalChange,
  onDeptChange,
  allowedDepartments,
  viewerRole,
  initialData,
  draftInitial,
  incomingSubmitter,
  currentUserName,
  onSubmit,
  onDeny,
  treasurerIncoming,
  incomingPhotoItemIds,
  updatingPhotoItemIds,
  onIncomingPhotoNeeded,
  onIncomingPhotoRequestsChange,
  selectedItemIds,
  onItemSelectionChange,
  onOpenSelection,
  onSaveDraft,
}: {
  onTotalChange: (n: number) => void;
  onDeptChange?: (d: string) => void;
  allowedDepartments?: string[];
  viewerRole?: string;
  initialData?: OrderRecord;
  draftInitial?: Draft;
  incomingSubmitter?: string;
  currentUserName: string;
  onSubmit?: (payload: {
    orderName: string;
    department: string;
    rows: FormRow[];
    recurring: boolean;
  }) => void | Promise<void>;
  onDeny?: () => void | Promise<void>;
  treasurerIncoming?: boolean;
  incomingPhotoItemIds?: Set<string>;
  updatingPhotoItemIds?: Set<string>;
  onIncomingPhotoNeeded?: (item: OrderItem, needed: boolean) => void;
  onIncomingPhotoRequestsChange?: (items: OrderItem[], needed: boolean) => void;
  selectedItemIds?: Set<string>;
  onItemSelectionChange?: (itemId: string, selected: boolean) => void;
  onOpenSelection?: () => void;
  onSaveDraft?: (d: Draft) => void | Promise<void>;
}) {
  const { departments } = useDashboardData();
  const selectableDepartments = allowedDepartments ?? departments;
  const isIncoming = incomingSubmitter !== undefined;

  const [rows, setRows] = useState<FormRow[]>(() => {
    if (draftInitial) {
      const r = [...draftInitial.rows];
      if (!rowHasContent(r[r.length - 1])) return r;
      r.push(mkRow());
      return r;
    }
    if (initialData) {
      const filled = initialData.items.map((item) => ({
        id: item.id,
        description: item.description,
        link: item.link,
        pricePerPiece: String(item.pricePerPiece || 0),
        quantity: String(item.quantity),
        orderType: item.orderType,
        urgency: item.urgency,
        comments: item.comments,
      }));
      if (!treasurerIncoming) {
        for (let i = 0; i < 3; i++) filled.push(mkRow());
      }
      return filled;
    }
    return Array.from({ length: INIT_ROWS }, mkRow);
  });
  const [orderName, setOrderName] = useState(
    draftInitial?.name ?? initialData?.name ?? ""
  );
  const [department, setDepartment] = useState(
    draftInitial?.department ?? initialData?.department ?? ""
  );
  const isSubleadSubmitter = viewerRole === "sublead";
  const approvedBy = isIncoming
    ? (initialData?.approvedBy ?? "")
    : isSubleadSubmitter
      ? ""
      : draftInitial?.approvedBy || initialData?.approvedBy || currentUserName;
  const submittedBy = isIncoming ? (incomingSubmitter ?? "") : currentUserName;
  const [isRecurring, setIsRecurring] = useState(
    draftInitial?.isRecurring ?? initialData?.isRecurring ?? false
  );
  const [draftSaved, setDraftSaved] = useState(false);
  const submittingRef = useRef(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const photoSelectAllRef = useRef<HTMLInputElement>(null);
  const incomingItems = initialData?.items ?? [];
  const requestedPhotoCount = incomingItems.filter((item) =>
    incomingPhotoItemIds?.has(item.id)
  ).length;
  const allPhotosRequested =
    incomingItems.length > 0 && requestedPhotoCount === incomingItems.length;
  const somePhotosRequested =
    requestedPhotoCount > 0 && requestedPhotoCount < incomingItems.length;

  useEffect(() => {
    if (photoSelectAllRef.current) {
      photoSelectAllRef.current.indeterminate = somePhotosRequested;
    }
  }, [somePhotosRequested]);

  function updateRow(i: number, patch: Partial<FormRow>) {
    const next = rows.map((row, idx) =>
      idx === i ? { ...row, ...patch } : row
    );
    if (i === next.length - 1 && rowHasContent(next[i])) {
      next.push(mkRow());
    }
    setRows(next);
    onTotalChange(rowsTotal(next));
  }

  function handleClear() {
    const empty = Array.from({ length: INIT_ROWS }, mkRow);
    setRows(empty);
    setOrderName("");
    setDepartment("");
    onTotalChange(0);
    onDeptChange?.("");
  }

  async function handleSubmit() {
    if (submittingRef.current) return;
    setSubmitError(null);
    const filledRows = rows.filter(rowHasContent);
    if (!orderName.trim()) {
      const message = "Enter an order list name.";
      setSubmitError(message);
      toast.error(message);
      return;
    }
    if (!department) {
      const message = "Select a department.";
      setSubmitError(message);
      toast.error(message);
      return;
    }
    if (!filledRows.length) {
      const message = "Add at least one order item.";
      setSubmitError(message);
      toast.error(message);
      return;
    }
    const invalidRow = filledRows.find(
      (row) =>
        !row.link.trim() ||
        !/^https?:\/\//i.test(row.link.trim()) ||
        !row.description.trim() ||
        !row.pricePerPiece ||
        !row.quantity ||
        !row.orderType ||
        !row.urgency
    );
    if (invalidRow) {
      const message =
        "Complete every item with a description, valid URL, price, quantity, type, and urgency.";
      setSubmitError(message);
      toast.error(message);
      return;
    }
    if (submittingRef.current) {
      return;
    }
    try {
      submittingRef.current = true;
      setIsSubmitting(true);
      await onSubmit?.({
        orderName: orderName.trim(),
        department,
        rows: filledRows,
        recurring: isRecurring,
      });
      handleClear();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to submit order";
      setSubmitError(message);
      toast.error(message);
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  }

  const total =
    rowsTotal(rows) +
    (treasurerIncoming
      ? incomingItems.reduce((sum, item) => sum + item.additionalCosts, 0)
      : 0);

  return (
    <div className="pb-6">
      <div className="flex items-start justify-between gap-4 mb-4">
        <div>
          <p className="font-mono text-[0.6rem] text-[#F0684D] uppercase tracking-[0.22em]">
            Form PR-25
          </p>
          <h2 className="mt-0.5 text-base font-semibold text-[#FFEDD1] tracking-tight">
            {isIncoming ? "Incoming Order Review" : "Order Requisition Sheet"}
          </h2>
        </div>
        <MetaFields
          approvedBy={approvedBy}
          submittedBy={isIncoming ? (incomingSubmitter ?? "") : submittedBy}
          onSubmittedByChange={undefined}
          submittedByReadOnly
        />
      </div>

      <div className="grid grid-cols-2 gap-3 mb-3">
        <label className="flex flex-col gap-1">
          <span className="font-mono text-[8.5px] text-[#7A6555] uppercase tracking-widest">
            Order list name
          </span>
          <input
            className={fieldCls}
            placeholder="e.g. September Hardware Batch"
            value={orderName}
            onChange={(e) => setOrderName(e.target.value)}
          />
        </label>
        <div className="flex flex-col gap-1">
          <span className="font-mono text-[8.5px] text-[#7A6555] uppercase tracking-widest">
            Department
          </span>
          <div className="flex items-center gap-2">
            <select
              className={selectCls}
              value={department}
              onChange={(e) => {
                setDepartment(e.target.value);
                onDeptChange?.(e.target.value);
              }}
            >
              <option value="">Select department</option>
              {selectableDepartments.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            {!isIncoming && (
              <label className="flex items-center gap-1.5 cursor-pointer shrink-0 select-none">
                <input
                  type="checkbox"
                  checked={isRecurring}
                  onChange={(e) => setIsRecurring(e.target.checked)}
                  className="w-3 h-3 accent-[#8b5cf6] cursor-pointer"
                />
                <span className="text-[10px] text-[#9C8272] whitespace-nowrap">
                  Recurring
                </span>
              </label>
            )}
          </div>
        </div>
      </div>

      {/* Sticky column header */}
      <div
        className={`${treasurerIncoming ? INCOMING_FORM_GRID : FORM_GRID} sticky top-0 z-10 bg-[#232120] border-b border-[#3D3330] pb-1.5 pt-1 mb-0.5 font-mono text-[8px] text-[#7A6555] uppercase tracking-widest`}
      >
        <span>#</span>
        {treasurerIncoming && <span aria-hidden="true" />}
        <span>Description</span>
        <span>Link / URL</span>
        <span>Price / pc</span>
        <span>Qty</span>
        <span>Type</span>
        <span>Urgency</span>
        <span>Comments</span>
        {treasurerIncoming && (
          <label className="flex items-center justify-center gap-1 whitespace-nowrap">
            <input
              ref={photoSelectAllRef}
              aria-label="Request photo for all items"
              checked={allPhotosRequested}
              disabled={updatingPhotoItemIds?.size !== 0}
              onChange={(event) =>
                onIncomingPhotoRequestsChange?.(
                  incomingItems,
                  event.target.checked
                )
              }
              type="checkbox"
            />
            Photo
          </label>
        )}
      </div>

      <div className="divide-y divide-[#3D3330]/40 mb-3">
        {rows.map((row, i) => (
          <div
            key={row.id}
            className={i % 5 === 4 ? "border-b border-[#3D3330]/60" : ""}
          >
            <div
              className={`${treasurerIncoming ? INCOMING_FORM_GRID : FORM_GRID} items-center py-1`}
            >
              <span className="font-mono text-[#7A6555] text-[9px]">
                {String(i + 1).padStart(2, "0")}
              </span>
              {treasurerIncoming && (
                <input
                  aria-label={`Select ${row.description || `item ${i + 1}`} for grouped ordering`}
                  checked={selectedItemIds?.has(row.id) ?? false}
                  className="mx-auto h-3.5 w-3.5 accent-[#FFD142]"
                  onChange={(event) =>
                    onItemSelectionChange?.(row.id, event.target.checked)
                  }
                  type="checkbox"
                />
              )}
              <input
                className={fieldCls}
                placeholder="Item description"
                value={row.description}
                onChange={(e) => updateRow(i, { description: e.target.value })}
              />
              <input
                className={fieldCls}
                placeholder="https://…"
                type="url"
                value={row.link}
                onChange={(e) => updateRow(i, { link: e.target.value })}
              />
              <input
                className={`${fieldCls} text-right font-mono`}
                type="number"
                min="0"
                step="0.01"
                placeholder="0.00"
                inputMode="decimal"
                value={row.pricePerPiece}
                onChange={(e) =>
                  updateRow(i, { pricePerPiece: e.target.value })
                }
              />
              <input
                className={`${fieldCls} text-right font-mono`}
                type="number"
                min="0"
                step="1"
                placeholder="0"
                inputMode="numeric"
                value={row.quantity}
                onChange={(e) => updateRow(i, { quantity: e.target.value })}
              />
              <select
                className={selectCls}
                value={row.orderType}
                onChange={(e) => updateRow(i, { orderType: e.target.value })}
              >
                <option value="">—</option>
                {ORDER_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <select
                className={selectCls}
                value={row.urgency}
                onChange={(e) => updateRow(i, { urgency: e.target.value })}
              >
                <option value="">—</option>
                {URGENCIES.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
              <input
                className={fieldCls}
                maxLength={200}
                value={row.comments}
                onChange={(e) => updateRow(i, { comments: e.target.value })}
              />
              {treasurerIncoming && (
                <input
                  aria-label={`Request photo for ${row.description || `item ${i + 1}`}`}
                  checked={incomingPhotoItemIds?.has(row.id) ?? false}
                  className="mx-auto h-3.5 w-3.5 accent-[#FFD142]"
                  disabled={updatingPhotoItemIds?.has(row.id) ?? false}
                  onChange={(event) => {
                    const item = incomingItems.find(
                      (incomingItem) => incomingItem.id === row.id
                    );
                    if (item) {
                      onIncomingPhotoNeeded?.(item, event.target.checked);
                    }
                  }}
                  type="checkbox"
                />
              )}
            </div>
            {isRecurring && rowHasContent(row) && (
              <div className="flex items-center gap-2 pb-1.5 pl-[calc(1.75rem+0.375rem)]">
                <span className="font-mono text-[8px] text-[#8b5cf6]/60 uppercase tracking-widest shrink-0">
                  Recur:
                </span>
                <input
                  className={`${fieldCls} w-16 font-mono`}
                  type="number"
                  min="1"
                  required={isRecurring}
                  placeholder="e.g. 2"
                  value={row.recurTime ?? ""}
                  onChange={(e) => updateRow(i, { recurTime: e.target.value })}
                />
                <select
                  className={`${selectCls} w-24`}
                  value={row.recurTimescale ?? "Days"}
                  onChange={(e) =>
                    updateRow(i, { recurTimescale: e.target.value })
                  }
                >
                  <option value="Days">Days</option>
                  <option value="Weeks">Weeks</option>
                  <option value="Months">Months</option>
                </select>
                <input
                  className={`${fieldCls} w-32`}
                  type="date"
                  required={isRecurring}
                  value={row.recurEndDate ?? ""}
                  onChange={(e) =>
                    updateRow(i, { recurEndDate: e.target.value })
                  }
                />
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Sticky footer */}
      <div
        className={`sticky bottom-0 bg-[#232120] border-t border-[#3D3330] pt-3 pb-1 flex items-center gap-4 ${treasurerIncoming ? "flex-row-reverse justify-end" : "justify-between"}`}
      >
        {submitError && (
          <p
            className="absolute bottom-12 left-0 text-[#F0684D] text-[11px]"
            role="alert"
          >
            {submitError}
          </p>
        )}
        <p className="text-[11px] text-[#9C8272]">
          Total:{" "}
          <span className="text-[#FFD142] font-mono font-semibold">
            {fmt(total)}
          </span>
          {isRecurring && (
            <span className="ml-2 text-[10px] text-[#8b5cf6]">recurring</span>
          )}
        </p>
        <div className="flex items-center gap-2">
          {!isIncoming && (
            <button
              onClick={handleClear}
              className="px-3 py-1.5 rounded-lg text-[11px] text-[#9C8272] hover:text-[#FFEDD1] hover:bg-white/5 transition-colors"
            >
              Clear
            </button>
          )}
          {!isIncoming && (
            <button
              onClick={() => {
                const draft: Draft = {
                  id: crypto.randomUUID(),
                  name: orderName,
                  department,
                  rows: rows.filter(rowHasContent),
                  approvedBy,
                  submittedBy,
                  savedAt: new Date().toISOString(),
                  isRecurring,
                };
                void Promise.resolve(onSaveDraft?.(draft)).catch((error) => {
                  toast.error(
                    error instanceof Error
                      ? error.message
                      : "Failed to save draft"
                  );
                });
                setDraftSaved(true);
                setTimeout(() => setDraftSaved(false), 2500);
              }}
              className={`px-3 py-1.5 rounded-lg border text-[11px] transition-colors ${
                draftSaved
                  ? "border-[#10b981]/50 text-[#10b981] bg-[#10b981]/10"
                  : "border-[#3D3330] text-[#9C8272] hover:border-[#4A3F38] hover:text-[#FFEDD1]"
              }`}
            >
              {draftSaved ? "✓ Saved" : "Save draft"}
            </button>
          )}
          {treasurerIncoming ? (
            <button
              disabled={!selectedItemIds?.size}
              onClick={onOpenSelection}
              className="px-5 py-1.5 rounded-lg border border-[#FFD142]/40 bg-[#FFD142]/10 text-[11px] font-semibold text-[#FFD142] transition-colors hover:border-[#FFD142]/70 hover:bg-[#FFD142]/15 disabled:cursor-not-allowed disabled:opacity-50"
              type="button"
            >
              Open selection
            </button>
          ) : (
            <button
              disabled={isSubmitting}
              onClick={() => void handleSubmit()}
              className={`px-5 py-1.5 rounded-lg border text-[11px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                isRecurring
                  ? "border-[#8b5cf6]/40 bg-[#8b5cf6]/10 text-[#8b5cf6] hover:border-[#8b5cf6]/70 hover:bg-[#8b5cf6]/15"
                  : "border-[#FFD142]/40 bg-[#FFD142]/10 text-[#FFD142] hover:border-[#FFD142]/70 hover:bg-[#FFD142]/15"
              }`}
            >
              {isSubmitting
                ? "Submitting…"
                : isIncoming
                  ? "Approve order"
                  : isRecurring
                    ? "Submit recurring"
                    : "Submit order"}
            </button>
          )}
          {isIncoming && !treasurerIncoming && (
            <button
              disabled={isSubmitting}
              onClick={() =>
                void Promise.resolve(onDeny?.()).catch((error) => {
                  const message =
                    error instanceof Error
                      ? error.message
                      : "Could not deny this order";
                  setSubmitError(message);
                  toast.error(message);
                })
              }
              className="px-5 py-1.5 rounded-lg border border-[#F0684D]/40 bg-[#F0684D]/10 text-[11px] font-semibold text-[#F0684D] hover:border-[#F0684D]/70 hover:bg-[#F0684D]/15 transition-colors"
            >
              Deny Order
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Incoming panel ─────────────────────────────────────────────────────────────
function IncomingPanel({
  orders,
  onTotalChange,
  onDeptChange,
  currentUserName,
  onApprove,
  onDeny,
  onPhotoNeeded,
  onPhotoRequestsUpdated,
  onReviewSelection,
  isTreasurer,
}: {
  orders: OrderRecord[];
  onTotalChange: (n: number) => void;
  onDeptChange: (d: string) => void;
  currentUserName: string;
  onApprove: (order: OrderRecord) => Promise<void>;
  onDeny: (order: OrderRecord) => Promise<void>;
  onPhotoNeeded: (item: OrderItem, needed: boolean) => Promise<void>;
  onPhotoRequestsUpdated: () => void;
  onReviewSelection: (
    items: OrderItem[],
    totalCosts: number,
    decision: "accepted" | "declined"
  ) => Promise<void>;
  isTreasurer: boolean;
}) {
  const [expandedId, setExpandedId] = useState<string | null>(
    orders[0]?.id ?? null
  );
  const [requestedPhotoItemIds, setRequestedPhotoItemIds] = useState<
    Set<string>
  >(
    () =>
      new Set(
        orders
          .flatMap((order) => order.items)
          .filter((item) => item.requiresPhoto)
          .map((item) => item.id)
      )
  );
  const [updatingPhotoItemIds, setUpdatingPhotoItemIds] = useState<Set<string>>(
    new Set()
  );
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(
    new Set()
  );
  const [selectionOpen, setSelectionOpen] = useState(false);
  const [totalCosts, setTotalCosts] = useState("");
  const [reviewingSelection, setReviewingSelection] = useState(false);
  const allItems = orders.flatMap((order) => order.items);
  const selectedItems = allItems.filter((item) => selectedItemIds.has(item.id));
  const selectedSubtotal = selectedItems.reduce(
    (sum, item) => sum + item.pricePerPiece * item.quantity,
    0
  );
  const parsedTotalCosts = Number(totalCosts);

  useEffect(() => {
    setRequestedPhotoItemIds(
      new Set(
        orders
          .flatMap((order) => order.items)
          .filter((item) => item.requiresPhoto)
          .map((item) => item.id)
      )
    );
  }, [orders]);

  useEffect(() => {
    const itemIds = new Set(
      orders.flatMap((order) => order.items.map((item) => item.id))
    );
    setSelectedItemIds((current) => {
      const next = new Set(
        [...current].filter((itemId) => itemIds.has(itemId))
      );
      return next.size === current.size ? current : next;
    });
  }, [orders]);

  async function updatePhotoRequests(items: OrderItem[], needed: boolean) {
    const previousSelection = requestedPhotoItemIds;
    setRequestedPhotoItemIds((current) => {
      const next = new Set(current);
      for (const item of items) {
        if (needed) {
          next.add(item.id);
        } else {
          next.delete(item.id);
        }
      }
      return next;
    });
    setUpdatingPhotoItemIds((current) => {
      const next = new Set(current);
      for (const item of items) {
        next.add(item.id);
      }
      return next;
    });

    const results = await Promise.allSettled(
      items.map((item) => onPhotoNeeded(item, needed))
    );
    const failedIds = new Set(
      results.flatMap((result, index) =>
        result.status === "rejected" ? [items[index].id] : []
      )
    );
    if (failedIds.size > 0) {
      setRequestedPhotoItemIds((current) => {
        const next = new Set(current);
        for (const itemId of failedIds) {
          if (previousSelection.has(itemId)) {
            next.add(itemId);
          } else {
            next.delete(itemId);
          }
        }
        return next;
      });
      toast.error("Could not update photo request for some items");
    }
    setUpdatingPhotoItemIds((current) => {
      const next = new Set(current);
      for (const item of items) {
        next.delete(item.id);
      }
      return next;
    });
    if (results.some((result) => result.status === "fulfilled")) {
      onPhotoRequestsUpdated();
    }
  }

  function openSelection() {
    if (selectedItems.length === 0) {
      return;
    }

    for (const item of selectedItems) {
      if (!URL.canParse(item.link)) {
        continue;
      }
      const url = new URL(item.link);
      if (url.protocol === "http:" || url.protocol === "https:") {
        window.open(url.toString(), "_blank", "noopener,noreferrer");
      }
    }

    setTotalCosts(selectedSubtotal.toFixed(2));
    setSelectionOpen(true);
  }

  async function reviewSelection(decision: "accepted" | "declined") {
    if (
      selectedItems.length === 0 ||
      !Number.isFinite(parsedTotalCosts) ||
      parsedTotalCosts < 0 ||
      reviewingSelection
    ) {
      return;
    }

    setReviewingSelection(true);
    try {
      await onReviewSelection(selectedItems, parsedTotalCosts, decision);
      setSelectedItemIds(new Set());
      setSelectionOpen(false);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not review selection"
      );
    } finally {
      setReviewingSelection(false);
    }
  }

  if (!orders.length)
    return (
      <div className="flex flex-col items-center justify-center py-20 text-[#4A3F38] gap-2">
        <span className="text-3xl">—</span>
        <span className="text-sm">No incoming orders</span>
      </div>
    );

  return (
    <div className="space-y-2 pb-4">
      {orders.map((order) => {
        const isOpen = expandedId === order.id;
        const total = calcTotal(order.items);
        return (
          <div
            key={order.id}
            className={`rounded-xl border transition-colors overflow-hidden ${
              isOpen
                ? "border-[#4A3F38] bg-[#232120]"
                : "border-[#3D3330] bg-[#1A1919]"
            }`}
          >
            {/* Collapsible header */}
            <div className="flex items-center gap-2.5 px-3 py-2.5">
              <button
                className="flex min-w-0 flex-1 items-center gap-2.5 text-left hover:bg-white/5 transition-colors"
                onClick={() => setExpandedId(isOpen ? null : order.id)}
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ background: STATUS_COLOR[order.status] }}
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-xs font-medium text-[#FFEDD1]">
                    {order.name}
                  </span>
                  {order.isRecurring && (
                    <span className="text-[9px] text-[#8b5cf6]">
                      Scheduled {order.submittedAt}
                    </span>
                  )}
                </span>
                <span className="text-[10px] text-[#9C8272] shrink-0">
                  {order.submittedBy}
                </span>
                <span className="text-[11px] font-mono text-[#C4A882] shrink-0">
                  {fmt(total)}
                </span>
                <span
                  className="text-[9px] font-semibold px-1.5 py-0.5 rounded-full shrink-0"
                  style={{
                    background: STATUS_COLOR[order.status] + "22",
                    color: STATUS_COLOR[order.status],
                  }}
                >
                  {STATUS_LABEL[order.status]}
                </span>
                <svg
                  className={`w-3 h-3 text-[#7A6555] shrink-0 transition-transform ${isOpen ? "rotate-180" : ""}`}
                  viewBox="0 0 12 12"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                >
                  <path d="M2 4.5 6 8.5l4-4" />
                </svg>
              </button>
            </div>

            {/* Expanded form */}
            {isOpen && (
              <div className="border-t border-[#3D3330] px-4 pt-2 overflow-auto max-h-[60vh]">
                <OrderForm
                  key={order.id}
                  onTotalChange={onTotalChange}
                  onDeptChange={onDeptChange}
                  initialData={order}
                  incomingSubmitter={order.submittedBy}
                  currentUserName={currentUserName}
                  treasurerIncoming={isTreasurer}
                  selectedItemIds={selectedItemIds}
                  onItemSelectionChange={(itemId, selected) =>
                    setSelectedItemIds((current) => {
                      const next = new Set(current);
                      if (selected) next.add(itemId);
                      else next.delete(itemId);
                      return next;
                    })
                  }
                  onOpenSelection={openSelection}
                  incomingPhotoItemIds={requestedPhotoItemIds}
                  updatingPhotoItemIds={updatingPhotoItemIds}
                  onIncomingPhotoNeeded={(item, needed) =>
                    void updatePhotoRequests([item], needed)
                  }
                  onIncomingPhotoRequestsChange={(items, needed) =>
                    void updatePhotoRequests(items, needed)
                  }
                  onSubmit={() => onApprove(order)}
                  onDeny={() => onDeny(order)}
                />
              </div>
            )}
          </div>
        );
      })}
      {selectionOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !reviewingSelection) {
              setSelectionOpen(false);
            }
          }}
        >
          <section
            aria-labelledby="grouped-order-review-title"
            aria-modal="true"
            className="w-full max-w-md rounded-xl border border-[#4A3F38] bg-[#232120] p-4 shadow-2xl"
            role="dialog"
          >
            <h2
              className="text-sm font-semibold text-[#FFEDD1]"
              id="grouped-order-review-title"
            >
              Review grouped order
            </h2>
            <p className="mt-1 text-[10px] text-[#9C8272]">
              {selectedItems.length} selected item
              {selectedItems.length === 1 ? "" : "s"} · Subtotal{" "}
              <span className="font-mono text-[#C4A882]">
                {fmt(selectedSubtotal)}
              </span>
            </p>
            <label className="mt-4 flex flex-col gap-1">
              <span className="font-mono text-[9px] uppercase tracking-widest text-[#7A6555]">
                Total costs
              </span>
              <input
                autoFocus
                className={fieldCls}
                min="0"
                onChange={(event) => setTotalCosts(event.target.value)}
                step="0.01"
                type="number"
                value={totalCosts}
              />
            </label>
            <p className="mt-2 text-[10px] text-[#9C8272]">
              Additional Costs:{" "}
              <span className="font-mono text-[#FFD142]">
                {Number.isFinite(parsedTotalCosts)
                  ? fmt(parsedTotalCosts - selectedSubtotal)
                  : "—"}
              </span>{" "}
              total, distributed evenly per item.
            </p>
            <div className="mt-5 flex justify-end gap-2 border-t border-[#3D3330] pt-3">
              <button
                className="rounded-lg border border-[#3D3330] px-4 py-1.5 text-[11px] text-[#9C8272] transition-colors hover:text-[#FFEDD1] disabled:opacity-50"
                disabled={reviewingSelection}
                onClick={() => setSelectionOpen(false)}
                type="button"
              >
                Cancel
              </button>
              <button
                className="rounded-lg border border-[#F0684D]/40 bg-[#F0684D]/10 px-4 py-1.5 text-[11px] font-semibold text-[#F0684D] transition-colors hover:bg-[#F0684D]/15 disabled:opacity-50"
                disabled={
                  reviewingSelection ||
                  totalCosts.trim() === "" ||
                  !Number.isFinite(parsedTotalCosts) ||
                  parsedTotalCosts < 0
                }
                onClick={() => void reviewSelection("declined")}
                type="button"
              >
                Deny Order
              </button>
              <button
                className="rounded-lg border border-[#FFD142]/40 bg-[#FFD142]/10 px-4 py-1.5 text-[11px] font-semibold text-[#FFD142] transition-colors hover:bg-[#FFD142]/15 disabled:opacity-50"
                disabled={
                  reviewingSelection ||
                  totalCosts.trim() === "" ||
                  !Number.isFinite(parsedTotalCosts) ||
                  parsedTotalCosts < 0
                }
                onClick={() => void reviewSelection("accepted")}
                type="button"
              >
                {reviewingSelection ? "Saving…" : "Accept Order"}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function AdditionalCostsPanel({
  orders,
  onApply,
}: {
  orders: OrderRecord[];
  onApply: (items: OrderItem[], total: number) => Promise<void>;
}) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [amount, setAmount] = useState("");
  const [saving, setSaving] = useState(false);

  const selectedItems = orders.flatMap((order) =>
    order.items.filter((item) => selectedIds.has(item.id))
  );
  const parsedAmount = Number(amount);

  async function apply() {
    if (
      selectedItems.length === 0 ||
      !Number.isFinite(parsedAmount) ||
      parsedAmount < 0 ||
      saving
    ) {
      return;
    }
    setSaving(true);
    try {
      await onApply(selectedItems, parsedAmount);
      setSelectedIds(new Set());
      setAmount("");
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Failed to apply additional costs"
      );
    } finally {
      setSaving(false);
    }
  }

  function toggleOrder(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className="flex min-h-full flex-col gap-3 pb-20">
      <div className="flex items-start justify-between gap-3 border-b border-[#3D3330] pb-3">
        <div>
          <h2 className="text-sm font-semibold text-[#FFEDD1]">
            Additional costs
          </h2>
          <p className="mt-1 text-[10px] text-[#7A6555]">
            Select items, then distribute one total equally across them.
          </p>
        </div>
        <span className="shrink-0 text-[10px] text-[#C4A882]">
          {selectedItems.length} selected
        </span>
      </div>
      <div className="space-y-1.5">
        {orders.map((order) => (
          <section
            className="overflow-hidden rounded-xl border border-[#3D3330] bg-[#1A1919]"
            key={order.id}
          >
            <div className="flex items-center gap-3 border-b border-[#3D3330] px-3 py-2">
              <span className="min-w-0 flex-1 truncate text-xs font-medium text-[#FFEDD1]">
                {order.name}
              </span>
              <span className="shrink-0 text-[10px] text-[#9C8272]">
                {order.organizationName ?? order.department}
              </span>
              <span className="shrink-0 text-[9px] text-[#7A6555]">
                {order.status}
              </span>
            </div>
            {order.items.map((item) => (
              <label
                className="flex cursor-pointer items-center gap-3 border-b border-[#3D3330]/60 px-3 py-2 last:border-b-0 hover:bg-white/[0.03]"
                key={item.id}
              >
                <input
                  checked={selectedIds.has(item.id)}
                  className="h-3.5 w-3.5 accent-[#FFD142]"
                  onChange={() => toggleOrder(item.id)}
                  type="checkbox"
                />
                <span className="min-w-0 flex-1 truncate text-[11px] text-[#C9B9A8]">
                  {item.description}
                </span>
                <span className="shrink-0 text-[9px] text-[#7A6555]">
                  {item.quantity} × {fmt(item.pricePerPiece)}
                </span>
                <span className="shrink-0 font-mono text-[10px] text-[#C4A882]">
                  Current {fmt(item.additionalCosts)}
                </span>
              </label>
            ))}
          </section>
        ))}
        {orders.length === 0 && (
          <div className="py-16 text-center text-sm text-[#7A6555]">
            No orders available
          </div>
        )}
      </div>
      <div className="sticky bottom-0 mt-auto flex flex-wrap items-end gap-3 border-t border-[#3D3330] bg-[#232120] pt-3">
        <label className="flex min-w-48 flex-1 flex-col gap-1">
          <span className="font-mono text-[9px] uppercase tracking-widest text-[#7A6555]">
            Total additional costs
          </span>
          <input
            className={fieldCls}
            min="0"
            onChange={(event) => setAmount(event.target.value)}
            placeholder="0.00"
            step="0.01"
            type="number"
            value={amount}
          />
        </label>
        <button
          className="rounded-lg border border-[#FFD142]/40 bg-[#FFD142]/10 px-4 py-2 text-[11px] font-semibold text-[#FFD142] transition-colors hover:bg-[#FFD142]/15 disabled:cursor-not-allowed disabled:opacity-40"
          disabled={
            selectedItems.length === 0 ||
            amount.trim() === "" ||
            !Number.isFinite(parsedAmount) ||
            parsedAmount < 0 ||
            saving
          }
          onClick={() => void apply()}
          type="button"
        >
          {saving ? "Applying…" : "Apply to selected"}
        </button>
      </div>
    </div>
  );
}

// ── Upload buttons ─────────────────────────────────────────────────────────────
function QRPopup({ itemId, onClose }: { itemId: string; onClose: () => void }) {
  const uploadUrl =
    typeof window === "undefined"
      ? `/order-photo/${itemId}`
      : `${window.location.origin}/order-photo/${itemId}`;
  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="bg-[#232120] rounded-2xl border border-[#3D3330] p-5 shadow-2xl animate-slide-up"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-sm font-semibold text-[#FFEDD1]">
              Photo Needed
            </h3>
            <p className="text-[10px] text-[#7A6555] mt-0.5">
              Scan QR code with your phone to upload a photo
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-[#7A6555] hover:text-[#FFEDD1] transition-colors"
          >
            ✕
          </button>
        </div>
        <div className="inline-block rounded-xl bg-white p-3">
          <BitJsonQrCode
            contents={uploadUrl}
            size={140}
            backgroundColor="#FFFFFF"
            moduleColor="#1A1919"
            positionRingColor="#1A1919"
            positionCenterColor="#1A1919"
          />
        </div>
        <p className="text-center text-[10px] text-[#7A6555] mt-3">
          Scan to open upload link
        </p>
      </div>
    </div>
  );
}

function InvoiceUploadPopup({
  itemId,
  onClose,
  onUploaded,
}: {
  itemId: string;
  onClose: () => void;
  onUploaded: () => void;
}) {
  const [drag, setDrag] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  function handleFile(f: File) {
    setFile(f);
  }
  async function upload() {
    if (!file) return;
    setUploading(true);
    const form = new FormData();
    form.append("file", file);
    const response = await fetch(`/api/order-requests/${itemId}/attachments`, {
      method: "POST",
      body: form,
    });
    setUploading(false);
    if (!response.ok) {
      toast.error("Invoice upload failed");
      return;
    }
    onUploaded();
    onClose();
  }
  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="bg-[#232120] rounded-2xl border border-[#3D3330] p-5 w-80 shadow-2xl animate-slide-up"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-sm font-semibold text-[#FFEDD1]">
              Invoice Needed
            </h3>
            <p className="text-[10px] text-[#7A6555] mt-0.5">
              Upload or drag the invoice file here
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-[#7A6555] hover:text-[#FFEDD1] transition-colors"
          >
            ✕
          </button>
        </div>
        <div
          className={`rounded-xl border-2 border-dashed p-6 text-center cursor-pointer transition-colors ${drag ? "border-[#FFD142]/60 bg-[#FFD142]/8" : "border-[#3D3330] hover:border-[#4A3F38]"}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            const f = e.dataTransfer.files[0];
            if (f) handleFile(f);
          }}
          onClick={() => {
            const inp = document.createElement("input");
            inp.type = "file";
            inp.accept = ".pdf,image/*";
            inp.onchange = () => {
              if (inp.files?.[0]) handleFile(inp.files[0]);
            };
            inp.click();
          }}
        >
          {file ? (
            <div>
              <p className="text-xs text-[#10b981] font-medium truncate">
                {file.name}
              </p>
              <p className="text-[10px] text-[#7A6555] mt-1">
                {(file.size / 1024).toFixed(1)} KB
              </p>
            </div>
          ) : (
            <div>
              <p className="text-2xl text-[#4A3F38] mb-2">↑</p>
              <p className="text-xs text-[#9C8272]">Drop PDF or image here</p>
              <p className="text-[10px] text-[#7A6555] mt-1">
                or click to browse
              </p>
            </div>
          )}
        </div>
        {file && (
          <button
            onClick={() => void upload()}
            disabled={uploading}
            className="mt-3 w-full py-2 rounded-xl text-sm font-medium border border-[#10b981]/40 text-[#10b981] hover:bg-[#10b981]/10 transition-colors"
          >
            {uploading ? "Uploading..." : "Confirm Upload"}
          </button>
        )}
      </div>
    </div>
  );
}

function UploadButtons({
  item,
  onPhotoUploaded,
  onInvoiceUploaded,
  onPhotoNeededChange,
}: {
  item: OrderItem;
  onPhotoUploaded: () => void;
  onInvoiceUploaded: () => void;
  onPhotoNeededChange: (needed: boolean) => void;
}) {
  const [showQR, setShowQR] = useState(false);
  const [showInvoice, setShowInvoice] = useState(false);
  return (
    <div className="flex items-center gap-1.5 flex-wrap">
      <label className="flex items-center gap-1 text-[9px] text-[#9C8272] whitespace-nowrap">
        <input
          type="checkbox"
          checked={item.requiresPhoto}
          onChange={(event) => onPhotoNeededChange(event.target.checked)}
        />
        Request Photo
      </label>
      {item.requiresPhoto && !item.photoUploaded && (
        <button
          onClick={() => setShowQR(true)}
          title="Open photo upload QR code"
          className="text-[#FFD142] hover:text-[#FFEDD1]"
          aria-label="Open photo upload QR code"
        >
          ▣
        </button>
      )}
      {item.requiresPhoto && item.photoUploaded && (
        <span className="text-[9px] text-[#10b981]">✓ Photo</span>
      )}
      {item.requiresInvoice && !item.invoiceAdded && (
        <button
          onClick={() => setShowInvoice(true)}
          className="px-2 py-1 rounded border border-[#3D3330] text-[9px] text-[#9C8272] hover:border-[#FFD142]/50 hover:text-[#FFD142] transition-colors whitespace-nowrap"
        >
          🧾 Invoice Needed
        </button>
      )}
      {item.requiresInvoice && item.invoiceUploaded && (
        <span className="text-[9px] text-[#10b981]">✓ Invoice</span>
      )}
      {showQR && <QRPopup itemId={item.id} onClose={() => setShowQR(false)} />}
      {showInvoice && (
        <InvoiceUploadPopup
          itemId={item.id}
          onClose={() => setShowInvoice(false)}
          onUploaded={onInvoiceUploaded}
        />
      )}
    </div>
  );
}

// ── Order detail view ──────────────────────────────────────────────────────────
const DETAIL_GRID =
  "grid grid-cols-[1.75rem_minmax(9rem,1.25fr)_minmax(9rem,1.25fr)_4.5rem_3.5rem_6.5rem_5.5rem_minmax(7rem,1fr)] gap-1.5";

function OrderDetailView({
  order,
  onClose,
  isPast,
}: {
  order: OrderRecord;
  onClose: () => void;
  isPast: boolean;
}) {
  const router = useRouter();
  const { departments } = useDashboardData();
  const isPending = order.status === "pending";
  const uploadsOnly =
    order.status === "ordered" || order.status === "action_needed";

  const [items, setItems] = useState<OrderItem[]>(order.items);
  const [orderName, setOrderName] = useState(order.name);
  const [department, setDepartment] = useState(order.department);
  const [additionalCosts, setAdditionalCosts] = useState(
    order.additionalCosts.toFixed(2)
  );
  const [savingAdditionalCosts, setSavingAdditionalCosts] = useState(false);

  function updateItem(idx: number, patch: Partial<OrderItem>) {
    setItems((prev) =>
      prev.map((it, i) => (i === idx ? { ...it, ...patch } : it))
    );
  }

  async function updatePhotoNeeded(idx: number, needed: boolean) {
    const item = items[idx];
    updateItem(idx, { requiresPhoto: needed });
    const response = await fetch(`/api/order-requests/${item.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ photoNeeded: needed }),
    });
    if (!response.ok) {
      updateItem(idx, { requiresPhoto: !needed });
      toast.error("Could not update photo request");
    }
  }

  async function saveAdditionalCosts() {
    const parsed = Number(additionalCosts);
    if (!Number.isFinite(parsed) || parsed < 0 || savingAdditionalCosts) {
      return;
    }
    setSavingAdditionalCosts(true);
    const responses = await Promise.all(
      order.items.map((item, index) =>
        fetch(`/api/order-requests/${item.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            additionalCosts: index === 0 ? parsed.toFixed(2) : "0.00",
          }),
        })
      )
    );
    const failed = responses.find((response) => !response.ok);
    if (failed) {
      const body = (await failed.json().catch(() => null)) as {
        error?: string;
      } | null;
      toast.error(body?.error ?? "Failed to update additional costs");
      setSavingAdditionalCosts(false);
      return;
    }
    toast.success("Additional costs updated");
    setSavingAdditionalCosts(false);
    router.refresh();
  }

  const total = calcTotal(items);

  return (
    <div>
      <div className="flex items-center gap-3 mb-4 sticky top-0 z-20 bg-[#232120] pb-3 border-b border-[#3D3330]">
        <button
          onClick={onClose}
          className="text-[10px] text-[#9C8272] hover:text-[#FFEDD1] transition-colors flex items-center gap-1"
        >
          ← Back
        </button>
        <div className="flex-1 flex items-center gap-2 min-w-0">
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{ background: STATUS_COLOR[order.status] }}
          />
          {isPending ? (
            <input
              className="flex-1 h-7 rounded border border-[#3D3330] bg-[#1A1919] px-2 text-sm font-semibold text-[#FFEDD1] outline-none focus:border-[#FFD142]/60"
              value={orderName}
              onChange={(e) => setOrderName(e.target.value)}
            />
          ) : (
            <span className="text-sm font-semibold text-[#FFEDD1] truncate flex-1">
              {orderName}
            </span>
          )}
          <span
            className="text-[9px] font-semibold px-2 py-0.5 rounded-full shrink-0"
            style={{
              background: STATUS_COLOR[order.status] + "22",
              color: STATUS_COLOR[order.status],
            }}
          >
            {STATUS_LABEL[order.status]}
          </span>
        </div>
        <div className="text-sm font-mono font-semibold text-[#FFD142] shrink-0">
          {fmt(total)}
        </div>
      </div>

      <div className="mb-5 grid grid-cols-2 gap-3 text-[10px] sm:grid-cols-4">
        <div>
          <span className="font-mono text-[8px] text-[#7A6555] uppercase tracking-wider block mb-1">
            Department
          </span>
          {isPending ? (
            <select
              className={`${selectCls} text-[10px] h-7`}
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
            >
              {departments.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          ) : (
            <span className="text-[#C4A882]">{department}</span>
          )}
        </div>
        <div>
          <span className="font-mono text-[8px] text-[#7A6555] uppercase tracking-wider block mb-1">
            Submitted by
          </span>
          <span className="text-[#C4A882]">{order.submittedBy}</span>
        </div>
        <div>
          <span className="font-mono text-[8px] text-[#7A6555] uppercase tracking-wider block mb-1">
            Approved by
          </span>
          <span className="text-[#C4A882]">{order.approvedBy || "—"}</span>
        </div>
        <div>
          <span className="font-mono text-[8px] text-[#7A6555] uppercase tracking-wider block mb-1">
            Additional costs
          </span>
          {isPast ? (
            <div className="flex items-center gap-1.5">
              <span className="text-[#C4A882]">€</span>
              <input
                className="h-7 w-24 rounded border border-[#3D3330] bg-[#1A1919] px-2 text-right font-mono text-[10px] text-[#FFEDD1] outline-none focus:border-[#FFD142]/60"
                min="0"
                onChange={(event) => setAdditionalCosts(event.target.value)}
                step="0.01"
                type="number"
                value={additionalCosts}
              />
              <button
                className="rounded border border-[#FFD142]/40 px-2 py-1 text-[9px] text-[#FFD142] disabled:opacity-40"
                disabled={
                  savingAdditionalCosts ||
                  !Number.isFinite(Number(additionalCosts)) ||
                  Number(additionalCosts) < 0
                }
                onClick={() => void saveAdditionalCosts()}
                type="button"
              >
                {savingAdditionalCosts ? "Saving…" : "Save"}
              </button>
            </div>
          ) : (
            <span className="text-[#C4A882]">{fmt(order.additionalCosts)}</span>
          )}
        </div>
      </div>

      {isPending && (
        <div
          className={`${DETAIL_GRID} sticky top-[3.25rem] z-10 bg-[#232120] border-b border-[#3D3330] pb-1.5 pt-1 mb-0.5 font-mono text-[8px] text-[#7A6555] uppercase tracking-widest`}
        >
          <span>#</span>
          <span>Description</span>
          <span>Link / URL</span>
          <span>Price/pc</span>
          <span>Qty</span>
          <span>Type</span>
          <span>Urgency</span>
          <span>Comments</span>
        </div>
      )}

      <div className={isPending ? "divide-y divide-[#3D3330]/40" : "space-y-3"}>
        {items.map((item, idx) =>
          isPending ? (
            <div key={item.id} className="py-2">
              <div className={`${DETAIL_GRID} items-center mb-1.5`}>
                <span className="font-mono text-[#7A6555] text-[9px]">
                  {String(idx + 1).padStart(2, "0")}
                </span>
                <input
                  className={fieldCls}
                  placeholder="Item description"
                  value={item.description}
                  onChange={(e) =>
                    updateItem(idx, { description: e.target.value })
                  }
                />
                <input
                  className={fieldCls}
                  type="url"
                  placeholder="https://…"
                  value={item.link}
                  onChange={(e) => updateItem(idx, { link: e.target.value })}
                />
                <input
                  className={`${fieldCls} text-right font-mono`}
                  type="number"
                  min="0"
                  step="0.01"
                  value={item.pricePerPiece}
                  onChange={(e) =>
                    updateItem(idx, {
                      pricePerPiece: parseFloat(e.target.value) || 0,
                    })
                  }
                />
                <input
                  className={`${fieldCls} text-right font-mono`}
                  type="number"
                  min="0"
                  step="1"
                  value={item.quantity}
                  onChange={(e) =>
                    updateItem(idx, { quantity: parseInt(e.target.value) || 0 })
                  }
                />
                <select
                  className={selectCls}
                  value={item.orderType}
                  onChange={(e) =>
                    updateItem(idx, { orderType: e.target.value })
                  }
                >
                  <option value="">—</option>
                  {ORDER_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
                <select
                  className={selectCls}
                  value={item.urgency}
                  onChange={(e) => updateItem(idx, { urgency: e.target.value })}
                >
                  <option value="">—</option>
                  {URGENCIES.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
                <input
                  className={fieldCls}
                  maxLength={200}
                  value={item.comments}
                  onChange={(e) =>
                    updateItem(idx, { comments: e.target.value })
                  }
                />
              </div>
              <div className="flex items-center gap-3 pl-7">
                <span className="text-[9px] font-mono text-[#C4A882]">
                  {fmt(item.pricePerPiece)} × {item.quantity} ={" "}
                  <span className="text-[#FFD142] font-semibold">
                    {fmt(item.pricePerPiece * item.quantity)}
                  </span>
                </span>
                <UploadButtons
                  item={item}
                  onPhotoUploaded={() =>
                    updateItem(idx, { photoUploaded: true })
                  }
                  onInvoiceUploaded={() =>
                    updateItem(idx, { invoiceUploaded: true })
                  }
                  onPhotoNeededChange={(needed) =>
                    void updatePhotoNeeded(idx, needed)
                  }
                />
              </div>
            </div>
          ) : (
            <div
              key={item.id}
              className="p-4 rounded-xl bg-[#1A1919] border border-[#3D3330]"
            >
              <div className="flex items-start justify-between gap-4 mb-3">
                <div className="flex items-start gap-2 flex-1 min-w-0">
                  <span
                    className="w-2 h-2 rounded-full mt-1 shrink-0"
                    style={{ background: ITEM_STATUS_COLOR[item.status] }}
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[#FFEDD1]">
                      {item.description}
                    </p>
                    <a
                      href={item.link}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[10px] text-[#7A6555] hover:text-[#C4A882] transition-colors underline-offset-2 truncate block"
                    >
                      {item.link}
                    </a>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-xl font-semibold font-mono text-[#FFEDD1]">
                    {fmt(item.pricePerPiece * item.quantity)}
                  </p>
                  <p className="text-[10px] text-[#9C8272] font-mono">
                    {fmt(item.pricePerPiece)} × {item.quantity}
                  </p>
                  {item.additionalCosts > 0 && (
                    <p className="text-[10px] text-[#C4A882] font-mono">
                      + {fmt(item.additionalCosts)} additional
                    </p>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <span
                  className="text-[9px] font-semibold px-1.5 py-0.5 rounded-full"
                  style={{
                    background: ITEM_STATUS_COLOR[item.status] + "22",
                    color: ITEM_STATUS_COLOR[item.status],
                  }}
                >
                  {item.status}
                </span>
                <span className="text-[9px] text-[#7A6555] bg-[#2A2724] px-1.5 py-0.5 rounded-full">
                  {item.orderType}
                </span>
                <span className="text-[9px] text-[#7A6555]">
                  {item.urgency}
                </span>
                {item.comments && (
                  <span className="text-[9px] text-[#7A6555] italic">
                    "{item.comments}"
                  </span>
                )}
                {uploadsOnly && (
                  <div className="ml-auto">
                    <UploadButtons
                      item={item}
                      onPhotoUploaded={() =>
                        updateItem(idx, { photoUploaded: true })
                      }
                      onInvoiceUploaded={() =>
                        updateItem(idx, { invoiceUploaded: true })
                      }
                      onPhotoNeededChange={(needed) =>
                        void updatePhotoNeeded(idx, needed)
                      }
                    />
                  </div>
                )}
              </div>
            </div>
          )
        )}
      </div>

      {isPending && (
        <div className="sticky bottom-0 bg-[#232120] border-t border-[#3D3330] pt-3 pb-1 mt-3 flex items-center justify-between">
          <p className="text-[11px] text-[#9C8272]">
            Total:{" "}
            <span className="text-[#FFD142] font-mono font-semibold">
              {fmt(total)}
            </span>
          </p>
          <button className="px-5 py-1.5 rounded-lg border border-[#FFD142]/40 bg-[#FFD142]/10 text-[11px] font-semibold text-[#FFD142] hover:border-[#FFD142]/70 transition-colors">
            Save changes
          </button>
        </div>
      )}
    </div>
  );
}

// ── Overview list ──────────────────────────────────────────────────────────────
function OrderOverviewList({
  orders,
  isPast,
  hideHeader,
  onEditOrder,
  onRemoveRecurring,
  currentUserName,
  showOrganization,
}: {
  orders: OrderRecord[];
  isPast: boolean;
  hideHeader?: boolean;
  onEditOrder?: (order: OrderRecord) => void;
  onRemoveRecurring?: (order: OrderRecord) => Promise<void>;
  currentUserName: string;
  showOrganization?: boolean;
}) {
  const [selectedOrder, setSelectedOrder] = useState<OrderRecord | null>(null);
  const approvedBy = currentUserName;
  const [submittedBy, setSubmittedBy] = useState("Admin user");
  const [removedIds, setRemovedIds] = useState<Set<string>>(new Set());
  const [openIntervals, setOpenIntervals] = useState<Set<string>>(new Set());

  const invoiceNeededOrders = orders.filter((order) =>
    order.items.some((item) => item.requiresInvoice && !item.invoiceAdded)
  );
  const regularOrders = orders.filter(
    (order) => !order.isRecurring && !invoiceNeededOrders.includes(order)
  );
  const recurringOrders = orders.filter(
    (o) =>
      o.isRecurring && !removedIds.has(o.id) && !invoiceNeededOrders.includes(o)
  );

  // Group recurring by interval
  const recurGroups: Record<string, OrderRecord[]> = {};
  for (const o of recurringOrders) {
    const key = o.recurInterval ?? "Unknown";
    if (!recurGroups[key]) recurGroups[key] = [];
    recurGroups[key].push(o);
  }

  const sorted = [...regularOrders].sort((a, b) => {
    return (
      new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime()
    );
  });
  const sortedInvoiceNeeded = [...invoiceNeededOrders].sort(
    (a, b) =>
      new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime()
  );

  function toggleInterval(key: string) {
    setOpenIntervals((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const orderRow = (order: OrderRecord) => {
    const total = calcTotal(order.items);
    return (
      <button
        key={order.id}
        className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl border border-[#3D3330] bg-[#1A1919] hover:border-[#4A3F38] hover:bg-[#232120] transition-all text-left"
        onClick={() => setSelectedOrder(order)}
      >
        <span
          className="w-2 h-2 rounded-full shrink-0"
          style={{ background: STATUS_COLOR[order.status] }}
        />
        <span className="flex-1 text-xs font-medium text-[#FFEDD1] truncate">
          {order.name}
        </span>
        {showOrganization && (
          <span className="text-[10px] text-[#9C8272] shrink-0">
            {order.organizationName ?? "Unknown committee"}
          </span>
        )}
        <span className="text-[10px] text-[#9C8272] shrink-0">
          {order.department}
        </span>
        <span className="text-[11px] font-mono font-semibold text-[#C4A882] shrink-0">
          {fmt(total)}
        </span>
        <span
          className="text-[9px] font-semibold px-1.5 py-0.5 rounded-full shrink-0"
          style={{
            background: STATUS_COLOR[order.status] + "22",
            color: STATUS_COLOR[order.status],
          }}
        >
          {STATUS_LABEL[order.status]}
        </span>
        <span className="text-[#7A6555] text-[10px] shrink-0">→</span>
      </button>
    );
  };

  if (selectedOrder)
    return (
      <div>
        <OrderDetailView
          order={selectedOrder}
          onClose={() => setSelectedOrder(null)}
          isPast={isPast}
        />
      </div>
    );

  return (
    <div>
      {!hideHeader && (
        <div className="flex items-start justify-between mb-4 sticky top-0 z-10 bg-[#232120] pb-3 border-b border-[#3D3330]">
          <h2 className="text-sm font-semibold text-[#FFEDD1]">
            {isPast ? "Past Orders" : "Current Orders"}
          </h2>
          <MetaFields
            approvedBy={approvedBy}
            submittedBy={submittedBy}
            onSubmittedByChange={setSubmittedBy}
          />
        </div>
      )}

      {/* Regular orders */}
      {sortedInvoiceNeeded.length > 0 && (
        <div className="space-y-2 mb-4">
          <div className="flex items-center gap-2 mb-1">
            <span className="text-[9px] font-semibold text-[#F0684D] uppercase tracking-widest">
              Invoice needed
            </span>
            <div className="flex-1 h-px bg-[#3D3330]" />
          </div>
          {sortedInvoiceNeeded.map(orderRow)}
        </div>
      )}
      <div className="space-y-1.5 mb-4">
        {sorted.map(orderRow)}
        {sorted.length === 0 &&
          recurringOrders.length === 0 &&
          sortedInvoiceNeeded.length === 0 && (
            <div className="flex flex-col items-center justify-center py-16 text-[#4A3F38] gap-2">
              <span className="text-3xl font-thin">—</span>
              <span className="text-sm">No orders found</span>
            </div>
          )}
      </div>

      {/* Recurring groups */}
      {!isPast && Object.keys(recurGroups).length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center gap-2 mb-1">
            <span className="text-[9px] font-semibold text-[#8b5cf6] uppercase tracking-widest">
              Recurring Orders
            </span>
            <div className="flex-1 h-px bg-[#3D3330]" />
          </div>
          {Object.entries(recurGroups).map(([interval, grpOrders]) => {
            const isOpen = openIntervals.has(interval);
            const grpTotal = grpOrders.reduce(
              (s, o) => s + calcTotal(o.items),
              0
            );
            return (
              <div
                key={interval}
                className="rounded-xl border border-[#8b5cf6]/25 overflow-hidden"
              >
                {/* Group header */}
                <button
                  className="w-full flex items-center gap-2.5 px-3 py-2.5 bg-[#8b5cf6]/8 hover:bg-[#8b5cf6]/12 transition-colors text-left"
                  onClick={() => toggleInterval(interval)}
                >
                  <span className="w-2 h-2 rounded-full shrink-0 bg-[#8b5cf6]" />
                  <span className="flex-1 text-xs font-semibold text-[#c4b5fd]">
                    Every {interval}
                  </span>
                  <span className="text-[10px] text-[#9C8272] shrink-0">
                    {grpOrders.length} order{grpOrders.length !== 1 ? "s" : ""}
                  </span>
                  <span className="text-[11px] font-mono text-[#C4A882] shrink-0">
                    {fmt(grpTotal)}
                  </span>
                  <svg
                    className={`w-3 h-3 text-[#8b5cf6] shrink-0 transition-transform ${isOpen ? "rotate-180" : ""}`}
                    viewBox="0 0 12 12"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  >
                    <path d="M2 4.5 6 8.5l4-4" />
                  </svg>
                </button>
                {/* Group orders */}
                {isOpen && (
                  <div className="border-t border-[#8b5cf6]/20 divide-y divide-[#3D3330]/40">
                    {grpOrders.map((order) => {
                      const total = calcTotal(order.items);
                      return (
                        <div
                          key={order.id}
                          className="flex items-center gap-2.5 px-3 py-2.5 bg-[#1A1919]"
                        >
                          <span className="w-2 h-2 rounded-full shrink-0 bg-[#8b5cf6]" />
                          <button
                            className="flex-1 text-left min-w-0"
                            onClick={() => setSelectedOrder(order)}
                          >
                            <span className="text-xs font-medium text-[#FFEDD1] truncate block">
                              {order.name}
                            </span>
                            <span className="text-[9px] text-[#7A6555]">
                              {order.department}
                              {order.recurEndDate
                                ? ` · ends ${order.recurEndDate}`
                                : ""}
                            </span>
                          </button>
                          <span className="text-[11px] font-mono text-[#C4A882] shrink-0">
                            {fmt(total)}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              onClick={() => onEditOrder?.(order)}
                              className="px-2 py-0.5 rounded text-[9px] border border-[#4f6ef7]/40 text-[#4f6ef7] hover:bg-[#4f6ef7]/10 transition-colors"
                            >
                              Edit
                            </button>
                            <button
                              onClick={() => {
                                setRemovedIds(
                                  (prev) => new Set([...prev, order.id])
                                );
                                if (onRemoveRecurring) {
                                  onRemoveRecurring(order).catch((error) => {
                                    toast.error(
                                      error instanceof Error
                                        ? error.message
                                        : "Failed to remove recurring order"
                                    );
                                  });
                                }
                              }}
                              className="px-2 py-0.5 rounded text-[9px] border border-[#3D3330] text-[#7A6555] hover:border-[#f43f5e]/40 hover:text-[#f43f5e] hover:bg-[#f43f5e]/8 transition-colors"
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Clicked orders view ────────────────────────────────────────────────────────
function ClickedOrdersView({
  orders,
  onClose,
}: {
  orders: OrderRecord[];
  onClose: () => void;
}) {
  return (
    <div>
      <div className="flex items-center justify-between mb-3 sticky top-0 z-10 bg-[#232120] pb-2 border-b border-[#3D3330]">
        <h3 className="text-xs font-semibold text-[#FFEDD1]">
          Orders — {orders[0]?.monthLabel}
        </h3>
        <button
          onClick={onClose}
          className="text-[10px] text-[#7A6555] hover:text-[#F0684D] transition-colors"
        >
          ✕ Close
        </button>
      </div>
      <div className="space-y-2">
        {orders.map((o) => (
          <div
            key={o.id}
            className="p-3 rounded-xl border border-[#3D3330] bg-[#2A2724]"
          >
            <div className="flex items-center gap-2 mb-1">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ background: STATUS_COLOR[o.status] }}
              />
              <span className="flex-1 text-xs font-medium text-[#FFEDD1] truncate">
                {o.name}
              </span>
              <span className="text-xs font-mono font-semibold text-[#FFD142] shrink-0">
                {fmt(calcTotal(o.items))}
              </span>
            </div>
            <p className="text-[10px] text-[#7A6555]">
              {o.department} · {o.submittedBy} · {STATUS_LABEL[o.status]}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Drafts list ────────────────────────────────────────────────────────────────
function DraftsList({
  drafts,
  onLoad,
  onDelete,
}: {
  drafts: Draft[];
  onLoad: (d: Draft) => void;
  onDelete: (id: string) => void;
}) {
  if (!drafts.length)
    return (
      <div className="flex flex-col items-center justify-center py-16 text-[#4A3F38] gap-2">
        <span className="text-3xl font-thin">—</span>
        <span className="text-sm">No saved drafts</span>
      </div>
    );
  return (
    <div className="space-y-1.5 pb-4">
      {drafts.map((d) => {
        const total = rowsTotal(d.rows);
        const saved = new Date(d.savedAt);
        const timeStr =
          saved.toLocaleDateString("nl-NL", {
            day: "numeric",
            month: "short",
          }) +
          " " +
          saved.toLocaleTimeString("nl-NL", {
            hour: "2-digit",
            minute: "2-digit",
          });
        return (
          <div
            key={d.id}
            className="flex items-center gap-3 px-3 py-2.5 rounded-xl border border-[#3D3330] bg-[#1A1919]"
          >
            <div className="flex-1 min-w-0">
              <span className="text-xs font-medium text-[#FFEDD1] truncate block">
                {d.name || (
                  <span className="italic text-[#7A6555]">Untitled draft</span>
                )}
              </span>
              <span className="text-[9px] text-[#7A6555]">
                {d.department || "No dept"} · {fmt(total)} · {timeStr}
              </span>
            </div>
            <button
              onClick={() => onLoad(d)}
              className="px-2.5 py-1 rounded border border-[#3D3330] text-[9px] text-[#9C8272] hover:border-[#FFD142]/50 hover:text-[#FFD142] transition-colors whitespace-nowrap"
            >
              Open in Submit
            </button>
            <button
              onClick={() => onDelete(d.id)}
              className="text-[#7A6555] hover:text-[#F0684D] transition-colors text-[11px] px-1"
            >
              ✕
            </button>
          </div>
        );
      })}
    </div>
  );
}

// ── Reimbursement form ─────────────────────────────────────────────────────────
// columns: #(1.75rem) | name(1.5fr) | link(1fr) | price(4.5rem) | qty(3.5rem) | type(6.5rem) | urgency(5.5rem) | comments(1fr)
const REIMB_GRID =
  "grid grid-cols-[1.75rem_minmax(9rem,1.5fr)_minmax(7rem,1fr)_4.5rem_3.5rem_6.5rem_5.5rem_minmax(7rem,1fr)] gap-1.5";

interface ReimbRow {
  id: string;
  name: string;
  link: string;
  pricePerPiece: string;
  quantity: string;
  orderType: string;
  urgency: string;
  comments: string;
}
const mkReimbRow = (): ReimbRow => ({
  id: crypto.randomUUID(),
  name: "",
  link: "",
  pricePerPiece: "",
  quantity: "",
  orderType: "",
  urgency: "",
  comments: "",
});
const reimbRowHasContent = (r: ReimbRow) =>
  !!(
    r.name ||
    r.link ||
    r.pricePerPiece ||
    r.quantity ||
    r.orderType ||
    r.urgency ||
    r.comments
  );
const reimbRowIsComplete = (r: ReimbRow) =>
  Boolean(
    r.name.trim() &&
      r.pricePerPiece.trim() &&
      r.quantity.trim() &&
      r.orderType &&
      r.urgency &&
      r.comments.trim()
  );
const reimbRowsTotal = (rows: ReimbRow[]) =>
  rows.reduce(
    (s, r) =>
      s + (parseFloat(r.pricePerPiece) || 0) * (parseInt(r.quantity) || 1),
    0
  );

function ReimbursementForm({
  onSubmit,
  onSaveDraft,
  allowDraft = true,
}: {
  onSubmit: (r: Reimbursement, file: File) => void | Promise<void>;
  onSaveDraft?: (draft: Draft) => void;
  allowDraft?: boolean;
}) {
  const { departments } = useDashboardData();
  const [drag, setDrag] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [department, setDepartment] = useState("");
  const [orderName, setOrderName] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [draftSaved, setDraftSaved] = useState(false);
  const [rows, setRows] = useState<ReimbRow[]>([
    mkReimbRow(),
    mkReimbRow(),
    mkReimbRow(),
  ]);

  function handleFile(f: File) {
    setFile(f);
    const reader = new FileReader();
    reader.onload = (e) => setDataUrl(e.target?.result as string);
    reader.readAsDataURL(f);
  }

  function updateRow(i: number, patch: Partial<ReimbRow>) {
    const next = rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r));
    if (i === next.length - 1 && reimbRowHasContent(next[i]))
      next.push(mkReimbRow());
    setRows(next);
  }

  async function handleSubmit() {
    if (submittingRef.current) return;
    const filledRows = rows.filter(reimbRowHasContent);
    if (
      !filledRows.length ||
      !file ||
      !department ||
      !orderName.trim() ||
      filledRows.some((row) => !reimbRowIsComplete(row))
    )
      return;
    submittingRef.current = true;
    setSubmitting(true);
    const now = new Date();
    try {
      for (const row of filledRows) {
        const reimbursement = {
          id: crypto.randomUUID(),
          orderName: orderName.trim(),
          name: row.name || "Unnamed",
          department,
          submittedBy: "Admin user",
          submittedAt: now.toISOString(),
          monthLabel:
            now.toLocaleString("en-GB", { month: "short" }) +
            "'" +
            String(now.getFullYear()).slice(2),
          link: row.link,
          pricePerPiece: parseFloat(row.pricePerPiece) || 0,
          quantity: parseInt(row.quantity) || 1,
          orderType: row.orderType,
          urgency: row.urgency,
          comments: row.comments,
          status: "pending" as const,
          invoiceFile: file,
          invoiceDataUrl: dataUrl,
          isPast: false,
        };
        await onSubmit(reimbursement, file);
      }
      setSubmitted(true);
      setTimeout(() => {
        setSubmitted(false);
        setFile(null);
        setDataUrl(null);
        setDepartment("");
        setOrderName("");
        setRows([mkReimbRow(), mkReimbRow(), mkReimbRow()]);
      }, 2000);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Submission failed");
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  function handleSaveDraftClick() {
    const filledRows = rows.filter(reimbRowHasContent);
    if (!filledRows.length) return;
    const draft: Draft = {
      id: crypto.randomUUID(),
      name: orderName || `Reimbursement – ${department || "Draft"}`,
      department,
      rows: filledRows.map((r) => ({
        id: r.id,
        description: r.name,
        link: r.link,
        pricePerPiece: r.pricePerPiece,
        quantity: r.quantity,
        orderType: r.orderType,
        urgency: r.urgency,
        comments: r.comments,
        recurTime: "",
        recurTimescale: "Days",
        recurEndDate: "",
      })),
      approvedBy: "",
      submittedBy: "Admin user",
      savedAt: new Date().toISOString(),
    };
    onSaveDraft?.(draft);
    setDraftSaved(true);
    setTimeout(() => setDraftSaved(false), 2500);
  }

  const total = reimbRowsTotal(rows);

  return (
    <div className="pb-6">
      <div className="flex items-start justify-between gap-4 mb-4">
        <div>
          <p className="font-mono text-[0.6rem] text-[#10b981] uppercase tracking-[0.22em]">
            Form RB-25
          </p>
          <h2 className="mt-0.5 text-base font-semibold text-[#FFEDD1] tracking-tight">
            Reimbursement Request
          </h2>
        </div>
        <div className="flex flex-wrap items-end gap-2 shrink-0">
          <label className="flex flex-col gap-1">
            <span className="font-mono text-[8.5px] text-[#7A6555] uppercase tracking-widest">
              Order name
            </span>
            <input
              className={selectCls}
              onChange={(e) => setOrderName(e.target.value)}
              placeholder="e.g. September supplies"
              required
              value={orderName}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-mono text-[8.5px] text-[#7A6555] uppercase tracking-widest">
              Department
            </span>
            <select
              className={selectCls}
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
              required
            >
              <option value="">Select…</option>
              {departments.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {/* Invoice drop zone — compact */}
      <div
        className={`rounded-xl border-2 border-dashed px-4 py-3 cursor-pointer transition-colors mb-4 flex items-center gap-3 ${drag ? "border-[#10b981]/60 bg-[#10b981]/8" : file ? "border-[#10b981]/40 bg-[#10b981]/5" : "border-[#3D3330] hover:border-[#4A3F38]"}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          const f = e.dataTransfer.files[0];
          if (f) handleFile(f);
        }}
        onClick={() => {
          const inp = document.createElement("input");
          inp.type = "file";
          inp.accept = ".pdf,image/*";
          inp.onchange = () => {
            if (inp.files?.[0]) handleFile(inp.files[0]);
          };
          inp.click();
        }}
      >
        {file ? (
          <>
            {dataUrl?.startsWith("data:image") && (
              <img
                src={dataUrl}
                className="h-10 w-10 object-cover rounded-lg border border-[#3D3330] shrink-0"
                alt="invoice"
              />
            )}
            {!dataUrl?.startsWith("data:image") && (
              <span className="text-xl shrink-0">📄</span>
            )}
            <div className="flex-1 min-w-0">
              <p className="text-xs text-[#10b981] font-medium truncate">
                {file.name}
              </p>
              <p className="text-[10px] text-[#7A6555]">
                {(file.size / 1024).toFixed(1)} KB · Click to change
              </p>
            </div>
          </>
        ) : (
          <>
            <span className="text-2xl text-[#4A3F38] shrink-0"></span>
            <div>
              <p className="text-xs text-[#9C8272]">
                Drop invoice here or click to browse
              </p>
              <p className="text-[10px] text-[#7A6555]">
                PDF or image required
              </p>
            </div>
          </>
        )}
      </div>

      {/* Row header */}
      <div
        className={`${REIMB_GRID} sticky top-0 z-10 bg-[#232120] border-b border-[#3D3330] pb-1.5 pt-1 mb-0.5 font-mono text-[8px] text-[#7A6555] uppercase tracking-widest`}
      >
        <span>#</span>
        <span>Description</span>
        <span>Link / URL (optional)</span>
        <span>Price/pc</span>
        <span>Qty</span>
        <span>Type</span>
        <span>Urgency</span>
        <span>Comments</span>
      </div>

      <div className="divide-y divide-[#3D3330]/40 mb-3">
        {rows.map((row, i) => (
          <div key={row.id} className={`${REIMB_GRID} items-center py-1`}>
            <span className="font-mono text-[#7A6555] text-[9px]">
              {String(i + 1).padStart(2, "0")}
            </span>
            <input
              className={fieldCls}
              placeholder="Order name…"
              required={reimbRowHasContent(row)}
              value={row.name}
              onChange={(e) => updateRow(i, { name: e.target.value })}
            />
            <input
              className={fieldCls}
              type="url"
              placeholder="Optional URL"
              value={row.link}
              onChange={(e) => updateRow(i, { link: e.target.value })}
            />
            <input
              className={`${fieldCls} text-right font-mono`}
              type="number"
              min="0"
              step="0.01"
              placeholder="0.00"
              value={row.pricePerPiece}
              required={reimbRowHasContent(row)}
              onChange={(e) => updateRow(i, { pricePerPiece: e.target.value })}
            />
            <input
              className={`${fieldCls} text-right font-mono`}
              type="number"
              min="1"
              step="1"
              value={row.quantity}
              required={reimbRowHasContent(row)}
              onChange={(e) => updateRow(i, { quantity: e.target.value })}
            />
            <select
              className={selectCls}
              value={row.orderType}
              required={reimbRowHasContent(row)}
              onChange={(e) => updateRow(i, { orderType: e.target.value })}
            >
              <option value="">—</option>
              {ORDER_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <select
              className={selectCls}
              value={row.urgency}
              required={reimbRowHasContent(row)}
              onChange={(e) => updateRow(i, { urgency: e.target.value })}
            >
              <option value="">—</option>
              {URGENCIES.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </select>
            <input
              className={fieldCls}
              placeholder="Optional note…"
              maxLength={200}
              value={row.comments}
              required={reimbRowHasContent(row)}
              onChange={(e) => updateRow(i, { comments: e.target.value })}
            />
          </div>
        ))}
      </div>

      {/* Sticky footer */}
      <div className="sticky bottom-0 bg-[#232120] border-t border-[#3D3330] pt-3 pb-1 flex items-center justify-between gap-4">
        <p className="text-[11px] text-[#9C8272]">
          Total:{" "}
          <span className="text-[#10b981] font-mono font-semibold">
            {fmt(total)}
          </span>
        </p>
        <div className="flex items-center gap-2">
          {allowDraft && (
            <button
              onClick={handleSaveDraftClick}
              className={`px-3 py-1.5 rounded-lg border text-[11px] transition-colors ${
                draftSaved
                  ? "border-[#10b981]/50 text-[#10b981] bg-[#10b981]/10"
                  : "border-[#3D3330] text-[#9C8272] hover:border-[#4A3F38] hover:text-[#FFEDD1]"
              }`}
            >
              {draftSaved ? "✓ Saved" : "Save draft"}
            </button>
          )}
          <button
            onClick={handleSubmit}
            disabled={
              submitting ||
              !rows.some(reimbRowHasContent) ||
              !file ||
              !department ||
              !orderName.trim() ||
              rows
                .filter(reimbRowHasContent)
                .some((row) => !reimbRowIsComplete(row))
            }
            className={`px-5 py-1.5 rounded-lg border text-[11px] font-semibold transition-colors ${
              submitted
                ? "border-[#10b981]/50 text-[#10b981] bg-[#10b981]/10"
                : "border-[#10b981]/40 bg-[#10b981]/8 text-[#10b981] hover:bg-[#10b981]/15 disabled:opacity-40 disabled:cursor-not-allowed"
            }`}
          >
            {submitting
              ? "Submitting…"
              : submitted
                ? "✓ Submitted"
                : "Submit Reimbursement"}
          </button>
        </div>
      </div>
    </div>
  );
}

function ReimbursementInvoicePopup({
  r,
  onClose,
}: {
  r: Reimbursement;
  onClose: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="bg-[#232120] rounded-2xl border border-[#3D3330] shadow-2xl max-w-sm w-full p-5 animate-slide-up"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-3">
          <div>
            <h3 className="text-sm font-semibold text-[#FFEDD1]">
              {r.orderName || r.name}
            </h3>
            <p className="text-[10px] text-[#7A6555]">
              {r.name !== r.orderName && `Item: ${r.name} · `}
              {r.department} · {r.submittedBy}
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-[#7A6555] hover:text-[#FFEDD1] transition-colors"
          >
            ✕
          </button>
        </div>
        {r.imageUrl ? (
          <img
            src={r.imageUrl}
            alt={`${r.name} reimbursement`}
            className="w-full rounded-xl border border-[#3D3330] object-contain max-h-64"
          />
        ) : r.invoiceDataUrl && r.invoiceDataUrl.startsWith("data:image") ? (
          <img
            src={r.invoiceDataUrl}
            alt="invoice"
            className="w-full rounded-xl border border-[#3D3330] object-contain max-h-64"
          />
        ) : (
          <div className="rounded-xl border border-[#3D3330] bg-[#1A1919] p-6 text-center">
            <p className="text-3xl mb-2">📄</p>
            <p className="text-xs text-[#9C8272]">
              {r.invoiceFile?.name ?? "Invoice attached"}
            </p>
            <p className="text-[10px] text-[#7A6555] mt-1">
              PDF — preview not available
            </p>
          </div>
        )}
        <div className="mt-4 grid grid-cols-3 gap-2 text-center">
          {[
            ["Amount", fmt(r.pricePerPiece * r.quantity)],
            ["Qty", String(r.quantity)],
            ["Type", r.orderType || "—"],
          ].map(([l, v]) => (
            <div key={l} className="bg-[#1A1919] rounded-lg p-2">
              <p className="text-[9px] text-[#7A6555] uppercase tracking-wider">
                {l}
              </p>
              <p className="text-xs text-[#FFEDD1] font-semibold mt-0.5">{v}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function ReimbursementIncomingRow({
  reimbursements,
  isTreasurer,
  onAccept,
  onMarkPaid,
  onDeny,
}: {
  reimbursements: Reimbursement[];
  isTreasurer: boolean;
  onAccept: () => Promise<void>;
  onMarkPaid: () => Promise<void>;
  onDeny: (comment: string) => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [denying, setDenying] = useState(false);
  const [denyComment, setDenyComment] = useState("");
  const [submittingDeny, setSubmittingDeny] = useState(false);
  const firstReimbursement = reimbursements[0];
  const total = reimbursements.reduce(
    (sum, reimbursement) =>
      sum + reimbursement.pricePerPiece * reimbursement.quantity,
    0
  );

  async function submitDenial(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const comment = denyComment.trim();
    if (!comment || submittingDeny) {
      return;
    }
    setSubmittingDeny(true);
    try {
      await onDeny(comment);
      setDenying(false);
      setDenyComment("");
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to deny reimbursement"
      );
    } finally {
      setSubmittingDeny(false);
    }
  }

  return (
    <div className="overflow-hidden rounded-xl border border-[#3D3330] bg-[#1A1919]">
      <button
        className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-white/5"
        onClick={() => setExpanded((current) => !current)}
        type="button"
      >
        {firstReimbursement.imageUrl ? (
          <img
            src={firstReimbursement.imageUrl}
            alt=""
            className="h-9 w-9 shrink-0 rounded-md border border-[#3D3330] object-cover"
          />
        ) : (
          <span className="h-2 w-2 shrink-0 rounded-full bg-[#10b981]" />
        )}
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-[#FFEDD1]">
          {firstReimbursement.orderName || firstReimbursement.name}
        </span>
        <span className="shrink-0 text-[10px] text-[#9C8272]">
          {firstReimbursement.submittedBy} · {reimbursements.length} item
          {reimbursements.length === 1 ? "" : "s"}
        </span>
        <span className="shrink-0 font-mono text-[11px] text-[#C4A882]">
          {fmt(total)}
        </span>
        <span className="shrink-0 text-[#7A6555] text-[10px]">
          {expanded ? "⌃" : "⌄"}
        </span>
      </button>
      {expanded && (
        <div className="space-y-3 border-t border-[#3D3330] px-4 py-3">
          {firstReimbursement.imageUrl ? (
            <img
              src={firstReimbursement.imageUrl}
              alt={`${firstReimbursement.orderName || firstReimbursement.name} reimbursement`}
              className="max-h-72 w-full rounded-lg border border-[#3D3330] object-contain"
            />
          ) : (
            <div className="rounded-lg border border-[#3D3330] bg-[#232120] p-4 text-center text-xs text-[#7A6555]">
              No reimbursement photo found
            </div>
          )}
          <div className="divide-y divide-[#3D3330]/60">
            {reimbursements.map((reimbursement) => (
              <div
                className="grid grid-cols-2 gap-2 py-2 text-[10px] text-[#9C8272] first:pt-0 sm:grid-cols-4"
                key={reimbursement.id}
              >
                <span className="truncate">Item: {reimbursement.name}</span>
                <span>Quantity: {reimbursement.quantity}</span>
                <span>Type: {reimbursement.orderType}</span>
                <span>Urgency: {reimbursement.urgency}</span>
                <span className="font-mono text-[#C4A882]">
                  {fmt(reimbursement.pricePerPiece * reimbursement.quantity)}
                </span>
                <span className="col-span-2 sm:col-span-3">
                  {reimbursement.comments}
                </span>
              </div>
            ))}
          </div>
          {isTreasurer && (
            <p className="text-[11px] text-[#C4A882]">
              IBAN: {firstReimbursement.ibanNumber || "Not available"}
            </p>
          )}
          {firstReimbursement.paymentComment && (
            <div className="rounded-lg border border-[#F0684D]/30 bg-[#F0684D]/10 px-3 py-2">
              <p className="font-mono text-[9px] uppercase tracking-widest text-[#F0684D]">
                Payment not received
              </p>
              <p className="mt-1 text-xs text-[#FFEDD1]">
                {firstReimbursement.paymentComment}
              </p>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {!isTreasurer && (
              <button
                className="rounded-md bg-[#10b981]/15 px-2 py-1 text-[10px] text-[#10b981]"
                onClick={() => {
                  void onAccept().catch((error) => {
                    toast.error(
                      error instanceof Error
                        ? error.message
                        : "Failed to accept reimbursement"
                    );
                  });
                }}
                type="button"
              >
                Accept
              </button>
            )}
            {isTreasurer && (
              <>
                {denying ? (
                  <form
                    className="flex w-full items-center justify-end gap-2"
                    onSubmit={submitDenial}
                  >
                    <input
                      autoFocus
                      className="min-w-0 flex-1 rounded-md border border-[#F0684D]/40 bg-[#1A1919] px-2 py-1 text-[10px] text-[#FFEDD1] outline-none placeholder:text-[#7A6555] focus:border-[#F0684D]"
                      maxLength={500}
                      onChange={(event) => setDenyComment(event.target.value)}
                      placeholder="Reason for denial"
                      required
                      value={denyComment}
                    />
                    <button
                      className="rounded-md bg-[#F0684D]/15 px-2 py-1 text-[10px] text-[#F0684D] disabled:opacity-40"
                      disabled={submittingDeny || !denyComment.trim()}
                      type="submit"
                    >
                      {submittingDeny ? "Denying…" : "Submit denial"}
                    </button>
                    <button
                      className="rounded-md px-2 py-1 text-[10px] text-[#9C8272] hover:text-[#FFEDD1]"
                      onClick={() => {
                        setDenying(false);
                        setDenyComment("");
                      }}
                      type="button"
                    >
                      Cancel
                    </button>
                  </form>
                ) : (
                  <>
                    <button
                      className="rounded-md bg-[#10b981]/15 px-2 py-1 text-[10px] text-[#10b981]"
                      onClick={() => {
                        void onMarkPaid().catch((error) => {
                          toast.error(
                            error instanceof Error
                              ? error.message
                              : "Failed to mark reimbursement paid"
                          );
                        });
                      }}
                      type="button"
                    >
                      Mark paid
                    </button>
                    <button
                      className="rounded-md bg-[#F0684D]/15 px-2 py-1 text-[10px] text-[#F0684D]"
                      onClick={() => setDenying(true)}
                      type="button"
                    >
                      Deny
                    </button>
                  </>
                )}
              </>
            )}
          </div>
          <div className="flex justify-end border-t border-[#3D3330] pt-3">
            <p className="text-[11px] text-[#9C8272]">
              Total:{" "}
              <span className="font-mono font-semibold text-[#C4A882]">
                {fmt(total)}
              </span>
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Main export ────────────────────────────────────────────────────────────────
export function OrdersPanel({
  data,
  userName,
  mode = "owner",
  teamOrganizations = [],
}: {
  data: BudgetData;
  userName: string;
  mode?:
    | "owner"
    | "treasurer"
    | "member"
    | "sublead"
    | "organization-treasurer";
  teamOrganizations?: TeamOrganization[];
}) {
  const router = useRouter();
  const {
    departmentIds,
    monthlySpend,
    orders,
    organizationId,
    reimbursements: persistedReimbursements,
    teams,
    viewer,
  } = useDashboardData();
  const isTreasurer = mode === "treasurer";
  const isMember = mode === "member";
  const isSublead = mode === "sublead";
  const isOrganizationTreasurer = mode === "organization-treasurer";
  const subleadDepartments =
    viewer?.role === "sublead"
      ? Object.entries(departmentIds)
          .filter(([, departmentId]) =>
            teams.some(
              (assignment) =>
                assignment.memberId === viewer.memberId &&
                assignment.departmentId === departmentId
            )
          )
          .map(([department]) => department)
      : [];
  const isPastReimbursement = (status: string) =>
    isTreasurer
      ? status === "successful" || status === "declined"
      : status !== "pending";
  const [tab, setTab] = useState<Tab>(
    isTreasurer ? "overview" : isMember ? "reimburse" : "submit"
  );
  const [formTotal, setFormTotal] = useState(0);
  const [formDept, setFormDept] = useState("");
  const [chartPeriod, setChartPeriod] = useState<Period>("6M");
  const [selectedOrganization, setSelectedOrganization] = useState("all");
  const [clickedOrders, setClickedOrders] = useState<OrderRecord[] | null>(
    null
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [reimbursements, setReimbursements] = useState<Reimbursement[]>(() =>
    persistedReimbursements.map((reimbursement) => ({
      ...reimbursement,
      submittedAt: reimbursement.submittedAt,
      monthLabel: new Date(reimbursement.submittedAt).toLocaleString("en-GB", {
        month: "short",
      }),
      invoiceFile: null,
      invoiceDataUrl: null,
      isPast: isPastReimbursement(reimbursement.status),
    }))
  );
  const [overviewSubTab, setOverviewSubTab] = useState<
    "orders" | "drafts" | "reimburse"
  >("orders");
  const [overviewSearch, setOverviewSearch] = useState("");
  const [viewingReimburse, setViewingReimburse] =
    useState<Reimbursement | null>(null);
  const [loadedDraft, setLoadedDraft] = useState<Draft | null>(null);
  const [submitKey, setSubmitKey] = useState(0);

  const orderRecords = orders.map(toOrderRecord);
  const persistedDrafts: Draft[] = orderRecords
    .filter((order) => order.status === "draft")
    .map((order) => ({
      id: order.id,
      name: order.name,
      department: order.department,
      rows: order.items.map((item) => ({
        id: item.id,
        description: item.description,
        link: item.link,
        pricePerPiece: String(item.pricePerPiece),
        quantity: String(item.quantity),
        orderType: item.orderType,
        urgency: item.urgency,
        comments: item.comments,
        recurTime: order.recurInterval?.split(" ")[0] ?? "",
        recurTimescale:
          order.recurInterval?.split(" ").slice(1).join(" ") ?? "Days",
        recurEndDate: order.recurEndDate?.slice(0, 10) ?? "",
      })),
      approvedBy: order.approvedBy,
      submittedBy: order.submittedBy,
      savedAt: order.submittedAt,
      isRecurring: order.isRecurring,
    }));
  const allPastOrders = orderRecords.filter(
    (o) => o.isPast && !isFutureScheduledOrder(o)
  );
  const currentOrders = orderRecords.filter(
    (o) =>
      !o.isPast &&
      !isFutureScheduledOrder(o) &&
      o.status !== "draft" &&
      (!isTreasurer || o.workflowStatus === "accepted")
  );
  const incomingOrders = orderRecords.filter((o) =>
    isTreasurer
      ? !o.isPast &&
        !isFutureScheduledOrder(o) &&
        (o.workflowStatus === "pending" || o.workflowStatus === "owner_review")
      : !o.isPast &&
        !isFutureScheduledOrder(o) &&
        (o.status === "owner_review" ||
          (o.status === "pending" &&
            o.submittedBy !== userName &&
            o.submittedByRole !== "treasurer"))
  );
  const incomingReimbursements = reimbursements.filter(
    (reimbursement) =>
      (isTreasurer && reimbursement.status === "accepted") ||
      (!isTreasurer && reimbursement.status === "pending")
  );
  const incomingReimbursementGroups = groupIncomingReimbursements(
    incomingReimbursements
  );
  const reconciliationComponents = (() => {
    const components = new Map<string, ReconciliationComponent>();
    for (const order of orderRecords) {
      if (
        order.workflowStatus !== "accepted" ||
        order.accepted !== "accepted" ||
        order.canceled
      ) {
        continue;
      }
      for (const item of order.items) {
        const id = item.groupedId
          ? `group:${item.groupedId}`
          : `order:${item.id}`;
        const existing = components.get(id);
        const attachmentLabels = [
          item.requiresPhoto
            ? item.photoUploaded
              ? "Photo added"
              : "Photo required"
            : "",
          item.requiresInvoice
            ? item.invoiceUploaded
              ? "Invoice added"
              : "Invoice required"
            : "",
        ].filter(Boolean);
        const itemDetails = [
          `Item: ${item.description}`,
          `Quantity: ${item.quantity}`,
          `Unit price: ${fmt(item.pricePerPiece)}`,
          `Additional costs: ${fmt(item.additionalCosts)}`,
          `Type: ${item.orderType || "Not specified"}`,
          `Urgency: ${item.urgency || "Not specified"}`,
          item.comments ? `Comments: ${item.comments}` : "",
          item.link ? `Product link: ${item.link}` : "",
        ].filter(Boolean);
        if (existing) {
          existing.amount +=
            item.pricePerPiece * item.quantity + item.additionalCosts;
          existing.itemCount = (existing.itemCount ?? 1) + 1;
          existing.attachments = Array.from(
            new Set([...existing.attachments, ...attachmentLabels])
          );
          existing.attachmentLinks = Array.from(
            new Map(
              [
                ...(existing.attachmentLinks ?? []),
                ...(item.attachmentLinks ?? []),
              ].map((attachment) => [attachment.url, attachment])
            ).values()
          );
          existing.details.push(...itemDetails);
          existing.subtitle = `${existing.itemCount} order items`;
        } else {
          components.set(id, {
            id,
            kind: "order",
            organizationId: order.organizationId,
            organizationName: order.organizationName ?? "Committee",
            department: order.department || "",
            title: order.name,
            subtitle: item.description,
            amount: item.pricePerPiece * item.quantity + item.additionalCosts,
            date: order.submittedAt,
            submittedBy: order.submittedBy,
            attachments: attachmentLabels,
            attachmentLinks: item.attachmentLinks ?? [],
            details: itemDetails,
            link: item.link || undefined,
            itemCount: item.groupedId ? 1 : undefined,
          });
        }
      }
    }
    for (const reimbursement of reimbursements) {
      if (
        reimbursement.status !== "accepted" &&
        reimbursement.status !== "successful"
      ) {
        continue;
      }
      components.set(`reimbursement:${reimbursement.id}`, {
        id: `reimbursement:${reimbursement.id}`,
        kind: "reimbursement",
        organizationId: reimbursement.organizationId,
        organizationName:
          orderRecords.find(
            (order) => order.organizationId === reimbursement.organizationId
          )?.organizationName ?? "Committee",
        department: reimbursement.department || "",
        title: reimbursement.orderName || reimbursement.name,
        subtitle: `${reimbursement.name} · ${reimbursement.submittedBy}`,
        amount: reimbursement.pricePerPiece * reimbursement.quantity,
        date: reimbursement.submittedAt,
        submittedBy: reimbursement.submittedBy,
        imageUrl: reimbursement.imageUrl,
        imageFullUrl: reimbursement.imageFullUrl,
        attachmentLinks: reimbursement.attachmentLinks ?? [],
        link: reimbursement.link,
        attachments: [
          reimbursement.imageUrl
            ? "Receipt/photo added"
            : "Receipt/photo missing",
          "Invoice attached to reimbursement",
        ],
        details: [
          `Item: ${reimbursement.name}`,
          `Quantity: ${reimbursement.quantity}`,
          `Unit price: ${fmt(reimbursement.pricePerPiece)}`,
          `Department: ${reimbursement.department || "Not specified"}`,
          `Type: ${reimbursement.orderType}`,
          `Urgency: ${reimbursement.urgency}`,
          reimbursement.comments ? `Comments: ${reimbursement.comments}` : "",
          reimbursement.ibanNumber ? `IBAN: ${reimbursement.ibanNumber}` : "",
          reimbursement.paymentComment
            ? `Payment note: ${reimbursement.paymentComment}`
            : "",
        ].filter(Boolean),
      });
    }
    return Array.from(components.values()).sort(
      (left, right) => Date.parse(right.date) - Date.parse(left.date)
    );
  })();

  async function submitReimbursement(reimbursement: Reimbursement, file: File) {
    const form = new FormData();
    form.append("id", reimbursement.id);
    form.append("organizationId", organizationId);
    form.append("orderName", reimbursement.orderName);
    form.append("name", reimbursement.name);
    form.append("department", reimbursement.department);
    form.append("link", reimbursement.link);
    form.append("pricePerPiece", String(reimbursement.pricePerPiece));
    form.append("quantity", String(reimbursement.quantity));
    form.append("orderType", reimbursement.orderType);
    form.append("urgency", reimbursement.urgency);
    form.append("comments", reimbursement.comments);
    form.append("file", file);
    const response = await fetch("/api/reimbursements", {
      method: "POST",
      body: form,
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as {
        error?: string;
      } | null;
      throw new Error(body?.error ?? "Failed to submit reimbursement");
    }
    const created = (await response.json()) as {
      reimbursement?: {
        id?: string;
        status?: string;
        submittedAt?: Date | string;
      };
    };
    setReimbursements((current) => [
      {
        ...reimbursement,
        id: created.reimbursement?.id ?? reimbursement.id,
        status: created.reimbursement?.status ?? reimbursement.status,
        submittedAt:
          created.reimbursement?.submittedAt?.toString() ??
          reimbursement.submittedAt,
      },
      ...current,
    ]);
  }

  async function updateReimbursement(
    reimbursement: Reimbursement,
    status: "accepted" | "declined" | "successful",
    denyComment?: string
  ) {
    const response = await fetch(`/api/reimbursements/${reimbursement.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status,
        ...(denyComment ? { denyComment } : {}),
      }),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as {
        error?: string;
      } | null;
      throw new Error(body?.error ?? "Failed to update reimbursement");
    }
    setReimbursements((current) =>
      current.map((item) =>
        item.id === reimbursement.id
          ? {
              ...item,
              status,
              denyComment,
              isPast: isPastReimbursement(status),
            }
          : item
      )
    );
  }

  // Filtered past orders for search
  const filteredPastOrders = allPastOrders.filter(
    (o) =>
      matchesSearch(o, searchQuery) &&
      (!isTreasurer ||
        selectedOrganization === "all" ||
        o.organizationId === selectedOrganization)
  );

  const organizationOptions = isTreasurer
    ? Array.from(
        new Map(
          orderRecords
            .filter((order) => order.organizationId && order.organizationName)
            .map((order) => [
              order.organizationId as string,
              {
                id: order.organizationId as string,
                name: order.organizationName as string,
              },
            ])
        ).values()
      ).sort((left, right) => left.name.localeCompare(right.name))
    : undefined;

  const treasurerMonthlySpend = isTreasurer
    ? Object.fromEntries(
        Array.from({ length: 12 }, (_, monthIndex) => {
          const spentBeforeMonth = orderRecords
            .filter(
              (order) =>
                order.workflowStatus === "accepted" &&
                new Date(order.submittedAt).getTime() <= Date.now() &&
                (!selectedOrganization ||
                  selectedOrganization === "all" ||
                  order.organizationId === selectedOrganization) &&
                new Date(order.submittedAt).getFullYear() === 2026 &&
                new Date(order.submittedAt).getMonth() <= monthIndex
            )
            .reduce((sum, order) => sum + calcTotal(order.items), 0);
          return [
            new Intl.DateTimeFormat("en-US", { month: "short" }).format(
              new Date(2026, monthIndex, 1)
            ),
            spentBeforeMonth,
          ];
        })
      )
    : null;

  const showOrderOverlay = tab === "submit" || tab === "incoming";

  // Pending amounts
  const pendingByMonth: Record<string, number> = {};
  orderRecords
    .filter((o) => o.status === "pending" && !o.isRecurring)
    .forEach((o) => {
      pendingByMonth[o.monthLabel] =
        (pendingByMonth[o.monthLabel] ?? 0) + calcTotal(o.items);
    });
  if (tab === "submit" && formTotal > 0)
    pendingByMonth["Sep"] = (pendingByMonth["Sep"] ?? 0) + formTotal;

  const recurringByMonth: Record<string, number> = {};
  for (let monthIndex = 0; monthIndex < 12; monthIndex++) {
    const monthEnd = new Date(2026, monthIndex + 1, 0, 23, 59, 59, 999);
    recurringByMonth[
      new Intl.DateTimeFormat("en-US", { month: "short" }).format(
        new Date(2026, monthIndex, 1)
      )
    ] = orderRecords
      .filter(
        (order) =>
          order.isRecurring &&
          !order.isPast &&
          !order.canceled &&
          new Date(order.submittedAt) <= monthEnd &&
          (!isTreasurer ||
            selectedOrganization === "all" ||
            order.organizationId === selectedOrganization)
      )
      .reduce((sum, order) => sum + calcTotal(order.items), 0);
  }

  const activeRecurTotal = orderRecords
    .filter((o) => o.isRecurring && !o.isPast && !o.canceled)
    .reduce((s, o) => s + calcTotal(o.items), 0);

  const graphMonthlySpend = isTreasurer
    ? {
        Total: Object.entries(treasurerMonthlySpend ?? {}).map(
          ([month, spent]) => ({ month, budget: 0, spent })
        ),
      }
    : monthlySpend;

  // ordersForMonth filtered by search (for chart tooltips in past tab)
  function filteredOrdersForMonth(month: string): OrderRecord[] {
    const sourceOrders = isTreasurer
      ? orderRecords.filter((order) => order.workflowStatus === "accepted")
      : filteredPastOrders;
    return sourceOrders.filter(
      (o) =>
        o.monthLabel === month &&
        matchesSearch(o, searchQuery) &&
        (!isTreasurer ||
          selectedOrganization === "all" ||
          o.organizationId === selectedOrganization)
    );
  }

  function handlePointClick(month: string) {
    const orders = filteredOrdersForMonth(month);
    if (orders.length > 0) setClickedOrders(orders);
  }

  async function handleSubmitOrder(payload: {
    orderName: string;
    department: string;
    rows: FormRow[];
    recurring: boolean;
  }) {
    const response = await fetch("/api/order-requests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        organizationId,
        mode: "submit",
        orderName: payload.orderName,
        department: payload.department,
        recurring: payload.recurring,
        rows: payload.rows.map((row) => ({
          description: row.description,
          link: row.link,
          pricePerPiece: row.pricePerPiece,
          quantity: row.quantity,
          orderType: row.orderType,
          urgency: row.urgency,
          comments: row.comments,
          recurringQuantity: row.recurTime || undefined,
          recurringUnit: row.recurTimescale || undefined,
          recurringEndAt: row.recurEndDate
            ? new Date(`${row.recurEndDate}T00:00:00.000Z`).toISOString()
            : undefined,
        })),
      }),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as {
        error?: string;
      } | null;
      throw new Error(body?.error ?? "Failed to submit order");
    }
    setLoadedDraft(null);
    setDrafts([]);
    setOverviewSubTab("orders");
    setTab("overview");
    router.refresh();
  }

  async function handleSaveDraft(draft: Draft) {
    const response = await fetch("/api/order-requests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        organizationId,
        mode: "draft",
        orderName: draft.name,
        department: draft.department,
        recurring: Boolean(draft.isRecurring),
        rows: draft.rows.map((row) => ({
          description: row.description,
          link: row.link,
          pricePerPiece: row.pricePerPiece || 0,
          quantity: row.quantity || 0,
          orderType: row.orderType || undefined,
          urgency: row.urgency || undefined,
          comments: row.comments,
          recurringQuantity: row.recurTime || undefined,
          recurringUnit: row.recurTimescale || undefined,
          recurringEndAt: row.recurEndDate
            ? new Date(`${row.recurEndDate}T00:00:00.000Z`).toISOString()
            : undefined,
        })),
      }),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as {
        error?: string;
      } | null;
      throw new Error(body?.error ?? "Failed to save draft");
    }
    setDrafts([]);
    setOverviewSubTab("drafts");
    setTab("overview");
    router.refresh();
  }

  async function updateIncomingOrder(
    order: OrderRecord,
    status: "accepted" | "declined"
  ) {
    await Promise.all(
      order.items.map(async (item) => {
        const response = await fetch(`/api/order-requests/${item.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status,
            ...(isTreasurer
              ? { accepted: status === "accepted" ? "accepted" : "denied" }
              : {}),
          }),
        });
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(body?.error ?? "Failed to update incoming order");
        }
      })
    );
    router.refresh();
  }

  async function reviewIncomingSelection(
    items: OrderItem[],
    totalCosts: number,
    decision: "accepted" | "declined"
  ) {
    const response = await fetch("/api/order-requests/group", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orderRequestIds: items.map((item) => item.id),
        totalCosts,
        decision,
      }),
    });
    if (!response.ok) {
      const responseBody = await response.text();
      let message: string | undefined;
      try {
        const body = JSON.parse(responseBody) as { error?: string };
        message = body.error;
      } catch {
        message = undefined;
      }
      throw new Error(
        message ??
          `Failed to review grouped order (HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""})`
      );
    }
    router.refresh();
  }

  async function updateIncomingPhotoRequest(item: OrderItem, needed: boolean) {
    const response = await fetch(`/api/order-requests/${item.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ photoNeeded: needed }),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as {
        error?: string;
      } | null;
      throw new Error(body?.error ?? "Failed to update photo request");
    }
  }

  async function applyAdditionalCosts(
    selectedItems: OrderItem[],
    total: number
  ) {
    const totalCents = Math.round(total * 100);
    const baseShareCents = Math.floor(totalCents / selectedItems.length);
    const remainderCents = totalCents % selectedItems.length;
    const responses = await Promise.all(
      selectedItems.map((item, itemIndex) =>
        fetch(`/api/order-requests/${item.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            additionalCosts:
              (baseShareCents + (itemIndex < remainderCents ? 1 : 0)) / 100,
          }),
        })
      )
    );
    const failed = responses.find((response) => !response.ok);
    if (failed) {
      const body = (await failed.json().catch(() => null)) as {
        error?: string;
      } | null;
      throw new Error(body?.error ?? "Failed to apply additional costs");
    }
    router.refresh();
  }

  async function removeRecurringOrder(order: OrderRecord) {
    const responses = await Promise.all(
      order.items.map((item) =>
        fetch(`/api/order-requests/${item.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ recurring: false }),
        })
      )
    );
    const failed = responses.find((response) => !response.ok);
    if (failed) {
      const body = (await failed.json().catch(() => null)) as {
        error?: string;
      } | null;
      throw new Error(body?.error ?? "Failed to remove recurring order");
    }
    router.refresh();
  }

  function handleLoadDraft(draft: Draft) {
    setLoadedDraft(draft);
    setSubmitKey((k) => k + 1);
    setTab("submit");
    setFormTotal(rowsTotal(draft.rows));
  }

  function handleDeleteDraft(id: string) {
    setDrafts((prev) => prev.filter((d) => d.id !== id));
  }

  const TABS: { id: Tab; label: string }[] = isMember
    ? [{ id: "reimburse", label: "Reimburse" }]
    : isSublead || isOrganizationTreasurer
      ? [
          { id: "submit", label: "Submit" },
          { id: "overview", label: "Overview" },
          { id: "past", label: "Past Orders" },
          { id: "reimburse", label: "Reimburse" },
        ]
      : [
          ...(!isTreasurer ? [{ id: "submit" as const, label: "Submit" }] : []),
          { id: "overview", label: "Overview" },
          { id: "incoming", label: "Incoming" },
          ...(isTreasurer
            ? [{ id: "reconcile" as const, label: "Payments" }]
            : []),
          { id: "past", label: "Past Orders" },
          ...(isTreasurer
            ? [{ id: "additional-costs" as const, label: "Additional costs" }]
            : []),
          ...(isTreasurer ? [{ id: "teams" as const, label: "Teams" }] : []),
          ...(!isTreasurer
            ? [{ id: "reimburse" as const, label: "Reimburse" }]
            : []),
        ];

  return (
    <div className="flex flex-col flex-1 min-h-0 gap-3">
      {/* Budget Bar */}
      {!isMember && (
        <BudgetBar
          data={data}
          orderAmount={showOrderOverlay ? formTotal : 0}
          recurringAmount={activeRecurTotal}
          showOrder={showOrderOverlay}
        />
      )}

      {/* Tab Buttons */}
      <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => {
              setTab(t.id);
              setClickedOrders(null);
              setSearchQuery("");
            }}
            className={`px-4 py-1.5 rounded-lg text-xs font-medium transition-all border ${
              tab === t.id
                ? "bg-[#2A2724] text-[#FFEDD1] border-[#4A3F38]"
                : "text-[#9C8272] hover:text-[#FFEDD1] hover:bg-white/5 border-transparent"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Chart — only in Past Orders tab */}
      {tab === "past" && (
        <div className="shrink-0 rounded-2xl border border-[#3D3330] bg-[#232120] px-4 pt-3 pb-3">
          <SpendingChart
            name="Total"
            color="#F0684D"
            monthlySpend={graphMonthlySpend}
            pendingByMonth={pendingByMonth}
            recurringByMonth={recurringByMonth}
            onPointClick={handlePointClick}
            filteredOrdersForMonth={filteredOrdersForMonth}
            title="Team Expenses"
            period={chartPeriod}
            onPeriodChange={setChartPeriod}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            organizationOptions={organizationOptions}
            selectedOrganization={selectedOrganization}
            onOrganizationChange={setSelectedOrganization}
          />
        </div>
      )}

      {/* Content Panel */}
      <div className="flex-1 min-h-0 rounded-2xl border border-[#3D3330] bg-[#232120] px-4 pt-4 overflow-auto">
        {clickedOrders ? (
          <ClickedOrdersView
            orders={clickedOrders}
            onClose={() => setClickedOrders(null)}
          />
        ) : (
          <>
            {tab === "submit" && (
              <OrderForm
                allowedDepartments={isSublead ? subleadDepartments : undefined}
                key={submitKey}
                viewerRole={viewer?.role}
                onTotalChange={setFormTotal}
                onDeptChange={setFormDept}
                draftInitial={loadedDraft ?? undefined}
                onSaveDraft={handleSaveDraft}
                onSubmit={handleSubmitOrder}
                currentUserName={userName}
              />
            )}
            {tab === "overview" && (
              <div>
                {/* Sub-tabs + search */}
                <div className="flex items-center gap-2 mb-4 sticky top-0 z-10 bg-[#232120] pb-3 border-b border-[#3D3330]">
                  <div className="flex items-center gap-1">
                    {(isTreasurer
                      ? (["orders"] as const)
                      : (["orders", "drafts", "reimburse"] as const)
                    ).map((st) => (
                      <button
                        key={st}
                        onClick={() => setOverviewSubTab(st)}
                        className={`px-3 py-1 rounded-md text-[11px] font-medium transition-colors ${
                          overviewSubTab === st
                            ? "bg-[#2A2724] text-[#FFEDD1]"
                            : "text-[#9C8272] hover:text-[#FFEDD1] hover:bg-white/5"
                        }`}
                      >
                        {st === "orders"
                          ? "Orders"
                          : st === "drafts"
                            ? `Drafts${drafts.length ? ` (${drafts.length})` : ""}`
                            : `Reimbursements${reimbursements.filter((r) => !r.isPast).length ? ` (${reimbursements.filter((r) => !r.isPast).length})` : ""}`}
                      </button>
                    ))}
                  </div>
                  <div className="flex-1" />
                  {overviewSubTab === "orders" && (
                    <div className="relative">
                      <svg
                        className="absolute left-2 top-1/2 -translate-y-1/2 w-3 h-3 text-[#7A6555]"
                        viewBox="0 0 12 12"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                      >
                        <circle cx="5" cy="5" r="3.5" />
                        <path d="M8 8l2.5 2.5" />
                      </svg>
                      <input
                        className="pl-6 pr-3 py-1 rounded-lg bg-[#1A1919] border border-[#3D3330] text-[11px] text-[#FFEDD1] placeholder-[#4A3F38] focus:outline-none focus:border-[#4A3F38] w-36 transition-colors"
                        placeholder="Search orders…"
                        value={overviewSearch}
                        onChange={(e) => setOverviewSearch(e.target.value)}
                      />
                    </div>
                  )}
                </div>
                {overviewSubTab === "orders" ? (
                  <OrderOverviewList
                    orders={currentOrders.filter((o) =>
                      matchesSearch(o, overviewSearch)
                    )}
                    isPast={false}
                    hideHeader
                    currentUserName={userName}
                    showOrganization
                    onRemoveRecurring={removeRecurringOrder}
                    onEditOrder={(order) => {
                      setLoadedDraft({
                        id: order.id,
                        name: order.name,
                        department: order.department,
                        rows: order.items.map((item) => ({
                          id: item.id,
                          description: item.description,
                          link: item.link,
                          pricePerPiece: String(item.pricePerPiece),
                          quantity: String(item.quantity),
                          orderType: item.orderType,
                          urgency: item.urgency,
                          comments: item.comments,
                          recurTime: order.recurInterval?.split(" ")[0] ?? "",
                          recurTimescale:
                            order.recurInterval
                              ?.split(" ")
                              .slice(1)
                              .join(" ") ?? "Days",
                          recurEndDate: order.recurEndDate?.slice(0, 10) ?? "",
                        })),
                        approvedBy: order.approvedBy,
                        submittedBy: order.submittedBy,
                        savedAt: new Date().toISOString(),
                        isRecurring: order.isRecurring,
                      });
                      setSubmitKey((k) => k + 1);
                      setTab("submit");
                    }}
                  />
                ) : overviewSubTab === "drafts" ? (
                  <DraftsList
                    drafts={[...drafts, ...persistedDrafts]}
                    onLoad={handleLoadDraft}
                    onDelete={handleDeleteDraft}
                  />
                ) : (
                  <div className="space-y-2">
                    {reimbursements.filter((r) => !r.isPast).length === 0 && (
                      <div className="flex flex-col items-center justify-center py-16 text-[#4A3F38] gap-2">
                        <span className="text-3xl font-thin">—</span>
                        <span className="text-sm">
                          No reimbursements submitted
                        </span>
                      </div>
                    )}
                    {reimbursements
                      .filter((r) => !r.isPast)
                      .map((r) => (
                        <button
                          key={r.id}
                          onClick={() => setViewingReimburse(r)}
                          className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl border border-[#10b981]/20 bg-[#10b981]/5 hover:border-[#10b981]/40 hover:bg-[#10b981]/10 transition-all text-left"
                        >
                          <span className="w-2 h-2 rounded-full shrink-0 bg-[#10b981]" />
                          <span className="flex-1 text-xs font-medium text-[#FFEDD1] truncate">
                            {r.name}
                          </span>
                          <span className="text-[10px] text-[#9C8272] shrink-0">
                            {r.department}
                          </span>
                          <span className="text-[11px] font-mono font-semibold text-[#10b981] shrink-0">
                            {fmt(r.pricePerPiece * r.quantity)}
                          </span>
                          <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded-full bg-[#10b981]/20 text-[#10b981] shrink-0">
                            Pending
                          </span>
                          <span className="text-[#7A6555] text-[10px] shrink-0">
                            →
                          </span>
                        </button>
                      ))}
                  </div>
                )}
              </div>
            )}
            {tab === "incoming" && (
              <div className="space-y-4">
                <IncomingPanel
                  orders={incomingOrders}
                  onTotalChange={setFormTotal}
                  onDeptChange={setFormDept}
                  currentUserName={userName}
                  onApprove={(order) => updateIncomingOrder(order, "accepted")}
                  onDeny={(order) => updateIncomingOrder(order, "declined")}
                  onPhotoNeeded={(item, needed) =>
                    updateIncomingPhotoRequest(item, needed)
                  }
                  onPhotoRequestsUpdated={() => router.refresh()}
                  onReviewSelection={reviewIncomingSelection}
                  isTreasurer={isTreasurer}
                />
                {incomingReimbursements.length > 0 && (
                  <div className="space-y-2">
                    <p className="font-mono text-[9px] uppercase tracking-widest text-[#7A6555]">
                      Reimbursements
                    </p>
                    {incomingReimbursementGroups.map((reimbursements) => (
                      <ReimbursementIncomingRow
                        key={reimbursements[0].id}
                        reimbursements={reimbursements}
                        isTreasurer={isTreasurer}
                        onAccept={async () => {
                          await Promise.all(
                            reimbursements.map((reimbursement) =>
                              updateReimbursement(reimbursement, "accepted")
                            )
                          );
                        }}
                        onMarkPaid={async () => {
                          await Promise.all(
                            reimbursements.map((reimbursement) =>
                              updateReimbursement(reimbursement, "successful")
                            )
                          );
                        }}
                        onDeny={async (comment) => {
                          await Promise.all(
                            reimbursements.map((reimbursement) =>
                              updateReimbursement(
                                reimbursement,
                                "declined",
                                comment
                              )
                            )
                          );
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
            {tab === "additional-costs" && isTreasurer && (
              <AdditionalCostsPanel
                orders={orderRecords.filter(
                  (order) =>
                    order.status !== "draft" &&
                    order.status !== "denied" &&
                    !order.canceled &&
                    order.items.length > 0
                )}
                onApply={applyAdditionalCosts}
              />
            )}
            {tab === "reconcile" && isTreasurer && (
              <PaymentReconciliation
                committees={teamOrganizations.map(
                  ({ id, name, budget, departments }) => ({
                    id,
                    name,
                    budget,
                    departments: departments ?? [],
                  })
                )}
                components={reconciliationComponents}
              />
            )}
            {tab === "teams" && isTreasurer && (
              <TeamsPanel organizations={teamOrganizations} />
            )}
            {tab === "past" && (
              <div>
                {isTreasurer ? (
                  <div className="space-y-5">
                    {Object.entries(
                      filteredPastOrders.reduce(
                        (groups, order) => {
                          const organization =
                            order.organizationName ?? "Unknown committee";
                          const year = new Date(
                            order.submittedAt
                          ).getFullYear();
                          const key = `${organization}\u0000${year}`;
                          if (!groups[key]) {
                            groups[key] = {
                              organization,
                              year,
                              orders: [],
                            };
                          }
                          groups[key].orders.push(order);
                          return groups;
                        },
                        {} as Record<
                          string,
                          {
                            organization: string;
                            year: number;
                            orders: OrderRecord[];
                          }
                        >
                      )
                    )
                      .sort(([, left], [, right]) => {
                        const organizationOrder =
                          left.organization.localeCompare(right.organization);
                        return organizationOrder || right.year - left.year;
                      })
                      .map(([key, group]) => (
                        <section key={key}>
                          <div className="mb-2 flex items-center gap-2">
                            <h3 className="text-[10px] font-semibold text-[#C4A882] uppercase tracking-widest">
                              {group.organization}
                            </h3>
                            <span className="text-[#7A6555] text-[10px]">
                              {group.year}
                            </span>
                            <div className="h-px flex-1 bg-[#3D3330]" />
                          </div>
                          <OrderOverviewList
                            orders={group.orders}
                            isPast
                            hideHeader
                            currentUserName={userName}
                            showOrganization={false}
                          />
                        </section>
                      ))}
                    {filteredPastOrders.length === 0 && (
                      <OrderOverviewList
                        orders={[]}
                        isPast
                        currentUserName={userName}
                        showOrganization
                      />
                    )}
                  </div>
                ) : (
                  <OrderOverviewList
                    orders={filteredPastOrders}
                    isPast
                    currentUserName={userName}
                  />
                )}
                {reimbursements.filter((r) => r.isPast).length > 0 && (
                  <div className="mt-4">
                    <div className="flex items-center gap-2 mb-2">
                      <span className="text-[9px] font-semibold text-[#10b981] uppercase tracking-widest">
                        Reimbursements
                      </span>
                      <div className="flex-1 h-px bg-[#3D3330]" />
                    </div>
                    <div className="space-y-1.5">
                      {reimbursements
                        .filter((r) => r.isPast)
                        .map((r) => (
                          <button
                            key={r.id}
                            onClick={() => setViewingReimburse(r)}
                            className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl border border-[#3D3330] bg-[#1A1919] hover:border-[#10b981]/30 transition-all text-left"
                          >
                            <span className="w-2 h-2 rounded-full shrink-0 bg-[#10b981]" />
                            <span className="flex-1 text-xs font-medium text-[#FFEDD1] truncate">
                              {r.orderName || r.name}
                            </span>
                            <span className="text-[10px] text-[#9C8272] shrink-0">
                              {r.monthLabel}
                            </span>
                            <span className="text-[11px] font-mono text-[#C4A882] shrink-0">
                              {fmt(r.pricePerPiece * r.quantity)}
                            </span>
                            <span className="text-[10px] text-[#7A6555] shrink-0">
                              →
                            </span>
                          </button>
                        ))}
                    </div>
                  </div>
                )}
              </div>
            )}
            {tab === "reimburse" && (
              <ReimbursementForm
                allowDraft={!isMember}
                onSubmit={submitReimbursement}
                onSaveDraft={handleSaveDraft}
              />
            )}
          </>
        )}
      </div>
      {viewingReimburse && (
        <ReimbursementInvoicePopup
          r={viewingReimburse}
          onClose={() => setViewingReimburse(null)}
        />
      )}
    </div>
  );
}
