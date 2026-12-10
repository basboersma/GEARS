"use client";

import Image from "next/image";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import type {
  TreasurerPaymentState,
  TreasurerPaymentTransaction,
} from "./types";

export interface ReconciliationComponent {
  id: string;
  kind: "order" | "reimbursement";
  organizationId?: string;
  organizationName: string;
  department: string;
  title: string;
  subtitle: string;
  amount: number;
  date: string;
  submittedBy: string;
  imageUrl?: string;
  imageFullUrl?: string;
  attachmentLinks?: { label: string; url: string }[];
  link?: string;
  attachments: string[];
  details: string[];
  itemCount?: number;
}

interface CommitteeBudget {
  id: string;
  name: string;
  budget: number;
  departments: string[];
}

const EMPTY_MATCHES: Record<string, string[]> = {};
const MAX_FILE_SIZE = 10 * 1024 * 1024;
const INITIAL_VISIBLE_ROWS = 100;
const ISO_DATE_PREFIX = /^\d{4}-\d{2}-\d{2}/;
const DUTCH_DATE_REGEX = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/;
const DATE_RANGE_REGEX =
  /(\d{1,2})\/(\d{1,2})\/(\d{4})\s*-\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/;
const DATE_RANGE_SEARCH_REGEX =
  /\d{1,2}\/\d{1,2}\/\d{4}\s*-\s*\d{1,2}\/\d{1,2}\/\d{4}/;
const WHITESPACE_REGEX = /\s+/;
function formatAmount(amount: number) {
  return new Intl.NumberFormat("nl-NL", {
    style: "currency",
    currency: "EUR",
  }).format(Math.abs(amount));
}

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString("nl-NL");
}

function dateKey(value: string) {
  const dutchDate = value.match(DUTCH_DATE_REGEX);
  if (dutchDate) {
    const [, day, month, year] = dutchDate;
    return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  }
  const isoDate = value.match(ISO_DATE_PREFIX)?.[0];
  if (isoDate) {
    return isoDate;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toISOString().slice(0, 10);
}

function parseDate(value: string) {
  const normalized = dateKey(value);
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

function dateRange(query: string) {
  const match = query.match(DATE_RANGE_REGEX);
  if (!match) {
    return null;
  }
  const [, fromDay, fromMonth, fromYear, toDay, toMonth, toYear] = match;
  const from = new Date(
    Date.UTC(Number(fromYear), Number(fromMonth) - 1, Number(fromDay))
  );
  const to = new Date(
    Date.UTC(Number(toYear), Number(toMonth) - 1, Number(toDay))
  );
  if (
    Number.isNaN(from.getTime()) ||
    Number.isNaN(to.getTime()) ||
    from.getUTCDate() !== Number(fromDay) ||
    from.getUTCMonth() !== Number(fromMonth) - 1 ||
    to.getUTCDate() !== Number(toDay) ||
    to.getUTCMonth() !== Number(toMonth) - 1 ||
    from > to
  ) {
    return null;
  }
  return { from, to };
}

function matchesSearch(query: string, value: string, date: string) {
  const range = dateRange(query);
  if (range) {
    const parsedDate = parseDate(date);
    if (
      !parsedDate ||
      parsedDate < range.from ||
      parsedDate > new Date(range.to.getTime() + 86_399_999)
    ) {
      return false;
    }
  }
  const terms = query
    .replace(DATE_RANGE_SEARCH_REGEX, "")
    .trim()
    .toLowerCase()
    .split(WHITESPACE_REGEX)
    .filter(Boolean);
  const normalizedValue = value.toLowerCase();
  return terms.every((term) => normalizedValue.includes(term));
}

function formatCurrency(value: number) {
  return new Intl.NumberFormat("nl-NL", {
    style: "currency",
    currency: "EUR",
  }).format(value);
}

function getBudgetStatusClass(remainingBudget: number | null) {
  if (remainingBudget === null) {
    return "text-[#7A6555]";
  }
  return remainingBudget < 0 ? "text-[#F0684D]" : "text-[#10b981]";
}

async function saveState(state: TreasurerPaymentState) {
  const response = await fetch("/api/treasurer/payment-reconciliation", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(state),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(body?.error ?? "Could not save payment reconciliation.");
  }
}

interface BalanceExportRow {
  date: string;
  counterparty: string;
  amount: number;
  description: string;
  reference: string;
  items: { title: string; department: string; amount: number }[];
  attachmentLinks: { label: string; url: string }[];
}

interface BalanceExportCommittee {
  id: string;
  name: string;
  departments: Map<string, { name: string; rows: BalanceExportRow[] }>;
}

function addBalanceExportRow(
  groups: Map<string, BalanceExportCommittee>,
  committeeId: string,
  committeeName: string,
  departmentName: string,
  row: BalanceExportRow
) {
  const committee = groups.get(committeeId) ?? {
    id: committeeId,
    name: committeeName,
    departments: new Map(),
  };
  const department = committee.departments.get(departmentName) ?? {
    name: departmentName,
    rows: [],
  };
  department.rows.push(row);
  committee.departments.set(departmentName, department);
  groups.set(committeeId, committee);
}

function addUnmatchedPaymentRow(
  groups: Map<string, BalanceExportCommittee>,
  payment: TreasurerPaymentTransaction,
  organizationId: string,
  selectedCommittee: CommitteeBudget | undefined
) {
  const assignedCommittee =
    organizationId !== "all" && selectedCommittee
      ? selectedCommittee
      : { id: "__unassigned__", name: "Unassigned transactions" };
  addBalanceExportRow(
    groups,
    assignedCommittee.id,
    assignedCommittee.name,
    "Unassigned",
    {
      date: payment.date,
      counterparty: payment.counterparty,
      amount: payment.amount,
      description: payment.description,
      reference: payment.reference,
      items: [],
      attachmentLinks: [],
    }
  );
}

function addLinkedPaymentRows(
  groups: Map<string, BalanceExportCommittee>,
  payment: TreasurerPaymentTransaction,
  linkedComponents: ReconciliationComponent[],
  committees: CommitteeBudget[]
) {
  const departments = new Map<string, ReconciliationComponent[]>();
  for (const component of linkedComponents) {
    const key = `${component.organizationId ?? ""}\u0000${component.department || "Unassigned"}`;
    departments.set(key, [...(departments.get(key) ?? []), component]);
  }
  const getWeight = (component: ReconciliationComponent) =>
    Math.max(component.amount, 0.01);
  const totalWeight = linkedComponents.reduce(
    (sum, component) => sum + getWeight(component),
    0
  );
  for (const [key, componentsInDepartment] of departments) {
    const [committeeId = "", departmentName = "Unassigned"] =
      key.split("\u0000");
    const committee = committees.find(({ id }) => id === committeeId);
    const allocation =
      componentsInDepartment.reduce(
        (sum, component) => sum + getWeight(component),
        0
      ) / totalWeight;
    addBalanceExportRow(
      groups,
      committeeId,
      committee?.name ?? "Committee",
      departmentName,
      {
        date: payment.date,
        counterparty: payment.counterparty,
        amount: payment.amount * allocation,
        description: payment.description,
        reference: payment.reference,
        items: componentsInDepartment.map((component) => ({
          title: component.title,
          department: component.department || "Unassigned",
          amount: component.amount,
        })),
        attachmentLinks: componentsInDepartment.flatMap(
          (component) => component.attachmentLinks ?? []
        ),
      }
    );
  }
}

function buildBalanceExportCommittees({
  transactions,
  matches,
  componentById,
  isComponentVisible,
  organizationId,
  selectedCommittee,
  committees,
}: {
  transactions: TreasurerPaymentTransaction[];
  matches: Record<string, string[]>;
  componentById: Map<string, ReconciliationComponent>;
  isComponentVisible: (component: ReconciliationComponent) => boolean;
  organizationId: string;
  selectedCommittee: CommitteeBudget | undefined;
  committees: CommitteeBudget[];
}) {
  const groups = new Map<string, BalanceExportCommittee>();
  for (const payment of transactions) {
    const linkedComponents = (matches[payment.id] ?? [])
      .map((id) => componentById.get(id))
      .filter(
        (component): component is ReconciliationComponent =>
          component !== undefined && isComponentVisible(component)
      );
    if (linkedComponents.length) {
      addLinkedPaymentRows(groups, payment, linkedComponents, committees);
    } else {
      addUnmatchedPaymentRow(
        groups,
        payment,
        organizationId,
        selectedCommittee
      );
    }
  }
  return Array.from(groups.values()).map((committee) => ({
    id: committee.id,
    name: committee.name,
    departments: Array.from(committee.departments.values()),
  }));
}

function PaymentCard({
  payment,
  linkedCount,
  onDrop,
  onSelect,
  active,
}: {
  payment: TreasurerPaymentTransaction;
  linkedCount: number;
  onDrop: (componentId: string, paymentId: string) => void;
  onSelect: () => void;
  active: boolean;
}) {
  return (
    <button
      className={`flex h-full min-h-32 w-full flex-col justify-center rounded-xl border bg-[#1A1919] px-4 py-3 text-left transition-colors ${
        active
          ? "border-[#B39AFF] ring-1 ring-[#B39AFF]/40"
          : "border-[#3D3330] hover:border-[#B39AFF]/60"
      }`}
      onClick={onSelect}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        const componentId = event.dataTransfer.getData("text/plain");
        if (componentId) {
          onDrop(componentId, payment.id);
        }
      }}
      type="button"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-semibold text-[#FFEDD1] text-sm">
            {payment.counterparty}
          </p>
          <p className="mt-1 text-[#9C8272] text-[11px]">
            {formatDate(payment.date)}
            {payment.counterpartyIban ? ` · ${payment.counterpartyIban}` : ""}
          </p>
        </div>
        <span
          className={`shrink-0 font-mono font-semibold text-sm ${
            payment.amount < 0 ? "text-[#FFEDD1]" : "text-[#10b981]"
          }`}
        >
          {payment.amount < 0 ? "−" : "+"}
          {formatAmount(payment.amount)}
        </span>
      </div>
      {(payment.description || payment.reference) && (
        <p className="mt-2 line-clamp-2 text-[#C4A882] text-[11px]">
          {[payment.description, payment.reference].filter(Boolean).join(" · ")}
        </p>
      )}
      <div className="mt-3 flex items-center justify-between border-[#3D3330] border-t pt-2">
        <span className="text-[#7A6555] text-[10px]">
          {linkedCount} linked item{linkedCount === 1 ? "" : "s"}
        </span>
        <span className="font-medium text-[#B39AFF] text-[10px]">
          Drop an item to link
        </span>
      </div>
    </button>
  );
}

function LinkedComponentCard({
  component,
  onRemove,
  onOpen,
}: {
  component: ReconciliationComponent;
  onRemove: () => void;
  onOpen: () => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 items-center gap-3 overflow-hidden rounded-lg border border-[#6F52C9]/70 bg-[#352A50] px-3 py-2 hover:bg-[#40335C]">
      <button
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
        onClick={onOpen}
        title={`${component.title} · ${formatAmount(component.amount)}`}
        type="button"
      >
        {component.imageUrl && (
          <Image
            alt=""
            className="h-9 w-9 shrink-0 rounded-md object-cover"
            height={36}
            src={component.imageUrl}
            unoptimized
            width={36}
          />
        )}
        <span className="min-w-0 flex-1">
          <p className="truncate font-medium text-[#FFEDD1] text-xs">
            {component.title}
          </p>
          <p className="truncate text-[#C4A882] text-[10px]">
            {component.organizationName} · {formatAmount(component.amount)}
            {component.itemCount ? ` · ${component.itemCount} items` : ""}
          </p>
        </span>
      </button>
      <button
        aria-label={`Unlink ${component.title}`}
        className="shrink-0 rounded px-2 py-1 text-[#C4A882] text-[10px] hover:bg-white/10 hover:text-[#FFEDD1]"
        onClick={onRemove}
        type="button"
      >
        Unlink
      </button>
    </div>
  );
}

function CandidateCard({
  component,
  onDragStart,
  onOpen,
}: {
  component: ReconciliationComponent;
  onDragStart: (event: React.DragEvent<HTMLButtonElement>) => void;
  onOpen: () => void;
}) {
  return (
    <button
      className="flex min-h-24 w-full cursor-grab items-center gap-3 rounded-xl border border-[#3D3330] bg-[#1A1919] px-3 py-3 text-left transition-colors hover:border-[#B39AFF]/60 active:cursor-grabbing"
      draggable
      onClick={onOpen}
      onDragStart={onDragStart}
      type="button"
    >
      {component.imageUrl ? (
        <Image
          alt=""
          className="h-10 w-10 shrink-0 rounded-lg object-cover"
          height={40}
          src={component.imageUrl}
          unoptimized
          width={40}
        />
      ) : (
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-[#2A2724] font-semibold text-[#B39AFF] text-xs">
          {component.kind === "order" ? "O" : "R"}
        </span>
      )}
      <span className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <p className="truncate font-semibold text-[#FFEDD1] text-xs">
            {component.title}
          </p>
          {component.itemCount && component.itemCount > 1 && (
            <span className="shrink-0 rounded-full bg-[#2A2724] px-2 py-0.5 text-[#C4A882] text-[9px]">
              {component.itemCount} grouped
            </span>
          )}
        </div>
        <p className="mt-1 truncate text-[#9C8272] text-[10px]">
          {component.organizationName} · {component.subtitle}
        </p>
        <p className="mt-1 truncate text-[#7A6555] text-[10px]">
          {component.attachments.join(" · ") || "No attachments"}
        </p>
      </span>
      <span className="shrink-0 text-right">
        <span className="block font-mono text-[#FFEDD1] text-xs">
          {formatAmount(component.amount)}
        </span>
        <span className="mt-1 block text-[#7A6555] text-[10px]">
          {formatDate(component.date)}
        </span>
      </span>
    </button>
  );
}

function ComponentDetailsPopup({
  component,
  onClose,
  onSelect,
}: {
  component: ReconciliationComponent;
  onClose: () => void;
  onSelect?: () => void;
}) {
  return (
    <div
      aria-labelledby="reconciliation-details-title"
      aria-modal="true"
      className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/75 p-4"
      role="dialog"
    >
      <section className="my-auto w-full max-w-2xl rounded-2xl border border-[#4A3F38] bg-[#232120] p-5 shadow-2xl sm:p-7">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="font-semibold text-[#B39AFF] text-[10px] uppercase tracking-widest">
              {component.kind === "order" ? "Accepted order" : "Reimbursement"}
            </p>
            <h2
              className="mt-1 font-semibold text-[#FFEDD1] text-lg"
              id="reconciliation-details-title"
            >
              {component.title}
            </h2>
            <p className="mt-1 text-[#9C8272] text-xs">
              {component.organizationName} · {formatDate(component.date)}
            </p>
          </div>
          <button
            aria-label="Close details"
            className="rounded-lg px-3 py-1 text-[#9C8272] text-sm hover:bg-white/5 hover:text-[#FFEDD1]"
            onClick={onClose}
            type="button"
          >
            Close
          </button>
        </div>
        {component.imageUrl && (
          <a
            href={component.imageFullUrl ?? component.imageUrl}
            rel="noreferrer"
            target="_blank"
            title="Open the full-resolution attachment"
          >
            <Image
              alt={`Receipt for ${component.title}`}
              className="mt-5 max-h-80 w-full rounded-xl border border-[#3D3330] object-contain"
              height={480}
              src={component.imageUrl}
              unoptimized
              width={720}
            />
          </a>
        )}
        {component.attachmentLinks && component.attachmentLinks.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {component.attachmentLinks.map((attachment) => (
              <a
                className="rounded-lg border border-[#3D3330] px-3 py-2 text-[#B39AFF] text-xs underline underline-offset-2"
                href={attachment.url}
                key={`${attachment.label}:${attachment.url}`}
                rel="noreferrer"
                target="_blank"
              >
                Open {attachment.label}
              </a>
            ))}
          </div>
        )}
        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          {[
            ["Value", formatCurrency(component.amount)],
            ["Submitted by", component.submittedBy || "Not recorded"],
            ["Committee", component.organizationName],
            ["Date", formatDate(component.date)],
            ...component.details.map((detail, index) => [
              `Details ${index + 1}`,
              detail,
            ]),
            ["Attachments", component.attachments.join(", ") || "None"],
          ].map(([label, value]) => (
            <div
              className="min-w-0 rounded-lg border border-[#3D3330] bg-[#1A1919] p-3"
              key={label}
            >
              <p className="text-[#7A6555] text-[9px] uppercase tracking-wider">
                {label}
              </p>
              <p className="mt-1 break-words text-[#FFEDD1] text-xs">{value}</p>
            </div>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          {component.link ? (
            <a
              className="inline-flex text-[#B39AFF] text-xs underline underline-offset-2"
              href={component.link}
              rel="noreferrer"
              target="_blank"
            >
              Open related link
            </a>
          ) : (
            <span />
          )}
          {onSelect && (
            <button
              className="rounded-lg bg-[#B39AFF]/15 px-3 py-2 font-semibold text-[#CBBEFF] text-xs hover:bg-[#B39AFF]/25"
              onClick={onSelect}
              type="button"
            >
              Select to link
            </button>
          )}
        </div>
      </section>
    </div>
  );
}

export function PaymentReconciliation({
  components,
  committees,
}: {
  components: ReconciliationComponent[];
  committees: CommitteeBudget[];
}) {
  const [filename, setFilename] = useState("");
  const [transactions, setTransactions] = useState<
    TreasurerPaymentTransaction[]
  >([]);
  const [matches, setMatches] =
    useState<Record<string, string[]>>(EMPTY_MATCHES);
  const [paymentSearch, setPaymentSearch] = useState("");
  const [itemSearch, setItemSearch] = useState("");
  const [organizationId, setOrganizationId] = useState("all");
  const [department, setDepartment] = useState("all");
  const [selectedPaymentId, setSelectedPaymentId] = useState<string | null>(
    null
  );
  const [detailsComponent, setDetailsComponent] =
    useState<ReconciliationComponent | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [visibleRows, setVisibleRows] = useState(INITIAL_VISIBLE_ROWS);
  const [selectedComponentId, setSelectedComponentId] = useState<string | null>(
    null
  );

  useEffect(() => {
    let active = true;
    fetch("/api/treasurer/payment-reconciliation")
      .then(async (response) => {
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(body?.error ?? "Could not load saved payment data.");
        }
        return (await response.json()) as TreasurerPaymentState | null;
      })
      .then((state) => {
        if (!(active && state)) {
          return;
        }
        setFilename(state.filename);
        setTransactions(state.transactions);
        setMatches(state.matches);
      })
      .catch((error: unknown) => {
        if (active) {
          setLoadError(
            error instanceof Error
              ? error.message
              : "Could not load payment data."
          );
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const componentById = useMemo(
    () => new Map(components.map((component) => [component.id, component])),
    [components]
  );
  const organizationOptions = useMemo(
    () =>
      committees
        .map((committee) => [committee.id, committee.name] as const)
        .sort((left, right) => left[1].localeCompare(right[1])),
    [committees]
  );
  const filteredTransactions = transactions
    .filter((payment) =>
      matchesSearch(
        paymentSearch,
        [
          payment.counterparty,
          payment.counterpartyIban,
          payment.description,
          payment.reference,
          payment.date,
          String(payment.amount),
        ].join(" "),
        payment.date
      )
    )
    .sort((left, right) => {
      if (left.id === selectedPaymentId) {
        return -1;
      }
      if (right.id === selectedPaymentId) {
        return 1;
      }
      const leftLinked = (matches[left.id] ?? []).length > 0;
      const rightLinked = (matches[right.id] ?? []).length > 0;
      return Number(leftLinked) - Number(rightLinked);
    });
  const visibleTransactions = filteredTransactions.slice(0, visibleRows);
  const activePayment = transactions.find(
    (payment) => payment.id === selectedPaymentId
  );
  const matchedIds = new Set(Object.values(matches).flat());
  const selectedCommittee = committees.find(
    (committee) => committee.id === organizationId
  );
  const departmentOptions = Array.from(
    new Set(
      (selectedCommittee
        ? selectedCommittee.departments
        : committees.flatMap((committee) => committee.departments)
      ).filter(Boolean)
    )
  ).sort((left, right) => left.localeCompare(right));
  const componentMatchesFilters = (component: ReconciliationComponent) =>
    (organizationId === "all" || component.organizationId === organizationId) &&
    (department === "all" || component.department === department) &&
    matchesSearch(
      itemSearch,
      [
        component.title,
        component.subtitle,
        component.organizationName,
        component.department,
        component.submittedBy,
        component.attachments.join(" "),
      ].join(" "),
      component.date
    );
  const availableComponents = components.filter((component) => {
    return !matchedIds.has(component.id) && componentMatchesFilters(component);
  });
  const suggestedComponents = activePayment
    ? availableComponents
        .filter(
          (component) => dateKey(component.date) === dateKey(activePayment.date)
        )
        .sort(
          (left, right) =>
            Math.abs(Math.abs(activePayment.amount) - left.amount) -
            Math.abs(Math.abs(activePayment.amount) - right.amount)
        )
    : [];
  const totalTransactionValue = transactions
    .filter((transaction) => {
      if (organizationId === "all") {
        return true;
      }
      return (matches[transaction.id] ?? []).some(
        (componentId) =>
          componentById.get(componentId)?.organizationId === organizationId
      );
    })
    .reduce((total, transaction) => total + Math.abs(transaction.amount), 0);
  const remainingBudget = selectedCommittee
    ? selectedCommittee.budget - totalTransactionValue
    : null;

  async function persist(next: TreasurerPaymentState): Promise<boolean> {
    setSaving(true);
    try {
      await saveState(next);
      setFilename(next.filename);
      setTransactions(next.transactions);
      setMatches(next.matches);
      setLoadError("");
      return true;
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not save payment data."
      );
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleUpload(file: File | undefined) {
    if (!file) {
      return;
    }
    if (!file.name.toLowerCase().endsWith(".csv")) {
      toast.error("Choose a CSV payment file.");
      return;
    }
    if (file.size > MAX_FILE_SIZE) {
      toast.error("The CSV file must be 10 MB or smaller.");
      return;
    }
    try {
      const formData = new FormData();
      formData.append("file", file);
      const response = await fetch(
        "/api/treasurer/payment-reconciliation/import",
        { method: "POST", body: formData }
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(body?.error ?? "Could not import the CSV file.");
      }
      const result = (await response.json()) as {
        transactions: TreasurerPaymentTransaction[];
        masterAddedCount: number;
      };
      const transactionsById = new Map(
        [...transactions, ...result.transactions].map((transaction) => [
          transaction.id,
          transaction,
        ])
      );
      const saved = await persist({
        filename: file.name,
        transactions: Array.from(transactionsById.values()),
        matches,
      });
      if (saved) {
        setSelectedComponentId(null);
        toast.success(
          `Imported ${result.transactions.length} transactions; ${result.masterAddedCount} were new to the master file.`
        );
      }
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not read the CSV file."
      );
    }
  }

  async function exportBalance() {
    if (!filteredTransactions.length) {
      toast.error("No transactions match the current search.");
      return;
    }
    const committeesForExport = buildBalanceExportCommittees({
      transactions: filteredTransactions,
      matches,
      componentById,
      isComponentVisible: componentMatchesFilters,
      organizationId,
      selectedCommittee,
      committees,
    });
    if (!committeesForExport.length) {
      toast.error("No transactions with a committee could be exported.");
      return;
    }
    const dateValues = filteredTransactions
      .map(({ date }) => dateKey(date))
      .sort();
    const title = `${dateValues[0]}-${dateValues.at(-1)}`;
    setExporting(true);
    try {
      const response = await fetch(
        "/api/treasurer/payment-reconciliation/export",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title,
            transactionIds: filteredTransactions.map(({ id }) => id),
            committees: committeesForExport,
          }),
        }
      );
      const body = (await response.json().catch(() => null)) as {
        error?: string;
        file?: { name: string; url?: string };
      } | null;
      if (!(response.ok && body?.file)) {
        throw new Error(body?.error ?? "Could not generate the balance file.");
      }
      if (body.file.url) {
        toast.success(`Balance saved: ${body.file.name}`, {
          action: {
            label: "Open",
            onClick: () =>
              window.open(body.file?.url, "_blank", "noopener,noreferrer"),
          },
        });
      } else {
        toast.success(`Balance saved: ${body.file.name}`);
      }
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not generate balance."
      );
    } finally {
      setExporting(false);
    }
  }

  async function linkComponent(componentId: string, paymentId: string) {
    if (saving || !componentById.has(componentId)) {
      return;
    }
    const linkedPayment = Object.entries(matches).find(([, ids]) =>
      ids.includes(componentId)
    )?.[0];
    if (linkedPayment && linkedPayment !== paymentId) {
      toast.error("This item is already linked to another payment.");
      return;
    }
    const currentIds = matches[paymentId] ?? [];
    if (currentIds.includes(componentId)) {
      return;
    }
    const saved = await persist({
      filename,
      transactions,
      matches: { ...matches, [paymentId]: [...currentIds, componentId] },
    });
    if (saved) {
      setSelectedComponentId(null);
      setSelectedPaymentId(paymentId);
    }
  }

  async function unlinkComponent(paymentId: string, componentId: string) {
    const nextMatches = { ...matches };
    nextMatches[paymentId] = (nextMatches[paymentId] ?? []).filter(
      (id) => id !== componentId
    );
    if (nextMatches[paymentId].length === 0) {
      delete nextMatches[paymentId];
    }
    await persist({ filename, transactions, matches: nextMatches });
  }

  return (
    <div className="flex min-h-full flex-col gap-5">
      <div className="grid gap-2 rounded-xl border border-[#3D3330] bg-[#1A1919] p-3 sm:grid-cols-[minmax(180px,1fr)_minmax(220px,1fr)_auto_auto]">
        <label className="flex flex-col gap-1 font-medium text-[#9C8272] text-[10px]">
          Committee
          <select
            className="h-10 rounded-lg border border-[#3D3330] bg-[#232120] px-3 text-[#FFEDD1] text-xs outline-none focus:border-[#B39AFF]"
            onChange={(event) => {
              setOrganizationId(event.target.value);
              setDepartment("all");
            }}
            value={organizationId}
          >
            <option value="all">All committees</option>
            {organizationOptions.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 font-medium text-[#9C8272] text-[10px]">
          Department
          <select
            className="h-10 rounded-lg border border-[#3D3330] bg-[#232120] px-3 text-[#FFEDD1] text-xs outline-none focus:border-[#B39AFF]"
            onChange={(event) => setDepartment(event.target.value)}
            value={department}
          >
            <option value="all">All departments</option>
            {departmentOptions.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
        <label className="flex h-10 cursor-pointer items-center justify-center self-end rounded-lg border border-[#B39AFF]/40 bg-[#B39AFF]/10 px-4 font-semibold text-[#CBBEFF] text-xs transition-colors hover:bg-[#B39AFF]/20">
          {saving ? "Saving…" : "Upload payment CSV"}
          <input
            accept=".csv,text/csv"
            className="sr-only"
            disabled={saving}
            onChange={(event) => {
              handleUpload(event.target.files?.[0]).catch((error: unknown) =>
                toast.error(
                  error instanceof Error
                    ? error.message
                    : "Could not read the CSV file."
                )
              );
              event.target.value = "";
            }}
            type="file"
          />
        </label>
        <button
          className="h-10 self-end rounded-lg border border-[#10b981]/40 bg-[#10b981]/10 px-4 font-semibold text-[#10b981] text-xs transition-colors hover:bg-[#10b981]/20 disabled:cursor-not-allowed disabled:opacity-50"
          disabled={exporting || saving || transactions.length === 0}
          onClick={() => {
            exportBalance();
          }}
          type="button"
        >
          {exporting ? "Generating…" : "Export balance"}
        </button>
      </div>

      {loadError && (
        <div
          className="rounded-lg border border-[#F0684D]/30 bg-[#F0684D]/10 px-3 py-2 text-[#FFEDD1] text-xs"
          role="alert"
        >
          {loadError}
        </div>
      )}

      {loading && (
        <p className="py-12 text-center text-[#9C8272] text-xs">
          Loading saved payment data…
        </p>
      )}
      {!loading && transactions.length === 0 && (
        <label className="flex min-h-52 cursor-pointer flex-col items-center justify-center rounded-xl border border-[#6F52C9]/60 border-dashed bg-[#352A50]/30 px-6 text-center hover:bg-[#352A50]/50">
          <span className="font-semibold text-[#CBBEFF] text-sm">
            Upload a payment CSV to get started
          </span>
          <span className="mt-2 text-[#9C8272] text-xs">
            Rabobank CSV files with Datum and Bedrag columns are supported.
          </span>
          <input
            accept=".csv,text/csv"
            className="sr-only"
            disabled={saving}
            onChange={(event) => {
              handleUpload(event.target.files?.[0]).catch((error: unknown) =>
                toast.error(
                  error instanceof Error
                    ? error.message
                    : "Could not read the CSV file."
                )
              );
              event.target.value = "";
            }}
            type="file"
          />
        </label>
      )}
      {!loading && transactions.length > 0 && (
        <>
          <div className="grid grid-cols-2 items-end gap-3 border-[#3D3330] border-b pb-3 max-sm:gap-2">
            <div className="min-w-0">
              <div className="mb-2 grid grid-cols-3 gap-2">
                <div>
                  <p className="font-semibold text-[#C4A882] text-[9px] uppercase tracking-wide">
                    Committee budget
                  </p>
                  <p className="mt-1 truncate font-mono text-[#FFEDD1] text-[11px]">
                    {selectedCommittee
                      ? formatCurrency(selectedCommittee.budget)
                      : "—"}
                  </p>
                </div>
                <div>
                  <p className="font-semibold text-[#C4A882] text-[9px] uppercase tracking-wide">
                    {selectedCommittee
                      ? "Linked transactions"
                      : "Total transaction value"}
                  </p>
                  <p className="mt-1 truncate font-mono text-[#FFEDD1] text-[11px]">
                    {formatCurrency(totalTransactionValue)}
                  </p>
                </div>
                <div>
                  <p className="font-semibold text-[#C4A882] text-[9px] uppercase tracking-wide">
                    Budget remaining
                  </p>
                  <p
                    className={`mt-1 truncate font-mono text-[11px] ${getBudgetStatusClass(remainingBudget)}`}
                  >
                    {remainingBudget === null
                      ? "Select committee"
                      : formatCurrency(remainingBudget)}
                  </p>
                </div>
              </div>
              <label className="block font-semibold text-[#C4A882] text-[11px] uppercase tracking-wider max-sm:text-[9px]">
                Payments from CSV
                <input
                  className="mt-2 h-10 w-full rounded-lg border border-[#3D3330] bg-[#232120] px-3 text-[#FFEDD1] text-xs outline-none placeholder:text-[#7A6555] focus:border-[#B39AFF]"
                  onChange={(event) => {
                    setPaymentSearch(event.target.value);
                    setVisibleRows(INITIAL_VISIBLE_ROWS);
                  }}
                  placeholder="Search payments…"
                  type="search"
                  value={paymentSearch}
                />
              </label>
              <div className="mt-2 flex items-center justify-between gap-2 text-[#7A6555] text-[10px]">
                <span className="truncate">{filename}</span>
                <span>{transactions.length} transactions</span>
              </div>
            </div>
            <div className="min-w-0">
              <div className="mb-2 flex min-h-9 items-center justify-end text-[#7A6555] text-[10px]">
                {availableComponents.length} unlinked accepted items
              </div>
              <label className="block font-semibold text-[#C4A882] text-[11px] uppercase tracking-wider max-sm:text-[9px]">
                Accepted orders & reimbursements
                <input
                  className="mt-2 h-10 w-full rounded-lg border border-[#3D3330] bg-[#232120] px-3 text-[#FFEDD1] text-xs outline-none placeholder:text-[#7A6555] focus:border-[#B39AFF]"
                  onChange={(event) => setItemSearch(event.target.value)}
                  placeholder="Search accepted items…"
                  type="search"
                  value={itemSearch}
                />
              </label>
              <div className="mt-2 flex items-center justify-between gap-2 text-[#7A6555] text-[10px]">
                <span>
                  {availableComponents.length} unlinked accepted items
                </span>
                <span className="shrink-0">
                  {saving
                    ? "Saving changes…"
                    : paymentInstruction(selectedComponentId)}
                </span>
              </div>
            </div>
          </div>
          <section className="grid grid-cols-2 gap-3">
            <div aria-hidden="true" />
            <div className="rounded-xl border border-[#3D3330] bg-[#1A1919] p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 className="font-semibold text-[#FFEDD1] text-xs">
                  Available accepted items
                </h3>
                <span className="text-[#7A6555] text-[10px]">
                  {availableComponents.length}
                </span>
              </div>
              <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                {availableComponents.length ? (
                  availableComponents.map((component) => (
                    <CandidateCard
                      component={component}
                      key={component.id}
                      onDragStart={(event) => {
                        event.dataTransfer.setData("text/plain", component.id);
                        event.dataTransfer.effectAllowed = "move";
                      }}
                      onOpen={() => setDetailsComponent(component)}
                    />
                  ))
                ) : (
                  <p className="rounded-lg border border-[#3D3330] bg-[#232120] px-3 py-4 text-center text-[#7A6555] text-xs">
                    No unlinked accepted items match these filters.
                  </p>
                )}
              </div>
            </div>
          </section>
          {activePayment && (
            <section className="grid grid-cols-2 gap-3">
              <div aria-hidden="true" />
              <div className="rounded-xl border border-[#6F52C9]/50 bg-[#241E31]/40 p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="truncate font-semibold text-[#CBBEFF] text-xs">
                      Same-date suggestions for {activePayment.counterparty}
                    </h3>
                    <p className="mt-1 text-[#9C8272] text-[10px]">
                      Closest value first · {formatDate(activePayment.date)}
                    </p>
                  </div>
                  <button
                    className="shrink-0 rounded px-2 py-1 text-[#9C8272] text-[10px] hover:bg-white/5 hover:text-[#FFEDD1]"
                    onClick={() => setSelectedPaymentId(null)}
                    type="button"
                  >
                    Clear
                  </button>
                </div>
                {suggestedComponents.length > 0 ? (
                  <div className="space-y-2">
                    {suggestedComponents.map((component) => (
                      <CandidateCard
                        component={component}
                        key={component.id}
                        onDragStart={(event) => {
                          event.dataTransfer.setData(
                            "text/plain",
                            component.id
                          );
                          event.dataTransfer.effectAllowed = "move";
                        }}
                        onOpen={() => setDetailsComponent(component)}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="rounded-lg border border-[#3D3330] bg-[#1A1919] px-3 py-4 text-center text-[#9C8272] text-xs">
                    No unlinked accepted items were found on this date.
                  </p>
                )}
              </div>
            </section>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div className="max-h-[60vh] space-y-3 overflow-y-auto pr-1">
              {visibleTransactions.map((payment) => (
                <div className="h-36" key={payment.id}>
                  <PaymentCard
                    active={selectedPaymentId === payment.id}
                    linkedCount={(matches[payment.id] ?? []).length}
                    onDrop={linkComponent}
                    onSelect={() => {
                      if (selectedComponentId) {
                        linkComponent(selectedComponentId, payment.id);
                      } else {
                        setSelectedPaymentId(payment.id);
                      }
                    }}
                    payment={payment}
                  />
                </div>
              ))}
            </div>
            <div className="max-h-[60vh] space-y-3 overflow-y-auto pr-1">
              {visibleTransactions.map((payment) => {
                const linkedComponents = (matches[payment.id] ?? [])
                  .map((id) => componentById.get(id))
                  .filter(
                    (component): component is ReconciliationComponent =>
                      component !== undefined &&
                      componentMatchesFilters(component)
                  );
                return (
                  <div
                    className="flex h-36 min-h-0 flex-col gap-1 rounded-xl border border-[#6F52C9]/50 border-dashed bg-[#241E31]/40 p-1"
                    key={payment.id}
                  >
                    {linkedComponents.length ? (
                      linkedComponents.map((component) => (
                        <LinkedComponentCard
                          component={component}
                          key={component.id}
                          onOpen={() => setDetailsComponent(component)}
                          onRemove={() =>
                            unlinkComponent(payment.id, component.id)
                          }
                        />
                      ))
                    ) : (
                      <div
                        className={`grid h-full place-items-center text-center text-xs ${
                          selectedPaymentId === payment.id
                            ? "text-[#CBBEFF]"
                            : "text-[#9C8272]"
                        }`}
                      >
                        Drop an accepted item here
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          {visibleTransactions.length < filteredTransactions.length && (
            <button
              className="mx-auto rounded-lg border border-[#3D3330] px-4 py-2 text-[#C4A882] text-xs hover:bg-white/5"
              onClick={() => setVisibleRows((current) => current + 100)}
              type="button"
            >
              Show more payments (
              {filteredTransactions.length - visibleTransactions.length}{" "}
              remaining)
            </button>
          )}
        </>
      )}
      {detailsComponent && (
        <ComponentDetailsPopup
          component={detailsComponent}
          onClose={() => setDetailsComponent(null)}
          onSelect={
            Object.values(matches).some((ids) =>
              ids.includes(detailsComponent.id)
            )
              ? undefined
              : () => {
                  setSelectedComponentId(detailsComponent.id);
                  setDetailsComponent(null);
                }
          }
        />
      )}
    </div>
  );
}

function paymentInstruction(selectedComponentId: string | null) {
  if (selectedComponentId) {
    return "Click a payment to link the selected item";
  }
  return "Drag an item onto a payment, or select it and click a payment";
}
