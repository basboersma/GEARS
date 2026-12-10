"use client";

import { useState } from "react";
import type { BoardLockRequirements } from "@/lib/board-lock";
import { BoardPermissionDialog } from "./board-permission-dialog";

export interface TeamOrganization {
  id: string;
  name: string;
  budget: number;
  boardLock: BoardLockRequirements;
  departments?: string[];
}

function formatBudget(value: number) {
  return new Intl.NumberFormat("en-US", {
    currency: "EUR",
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
    style: "currency",
  }).format(value);
}

function BudgetCard({ organization }: { organization: TeamOrganization }) {
  const [budget, setBudget] = useState(String(organization.budget));
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [permissionDialogOpen, setPermissionDialogOpen] = useState(false);

  const save = async () => {
    const amount = Number(budget);
    if (!Number.isFinite(amount) || amount < 0) {
      setError("Enter a valid non-negative budget.");
      return;
    }
    setRequesting(true);
    setError(null);
    setSuccess(null);
    try {
      const response = await fetch("/api/board-permission-requests", {
        body: JSON.stringify({
          action: "budget",
          organizationId: organization.id,
          target: JSON.stringify({ budget: amount }),
        }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      });
      const result = (await response.json().catch(() => null)) as {
        error?: string;
      } | null;
      if (!response.ok) {
        setError(result?.error ?? "Unable to request board approval.");
        return;
      }
      setPermissionDialogOpen(false);
      setSuccess("Budget proposal sent to the board for approval.");
    } catch {
      setError("Unable to request board approval. Check your connection.");
    } finally {
      setRequesting(false);
    }
  };

  return (
    <section className="flex min-h-[260px] w-[10%] min-w-64 flex-col justify-between rounded-2xl border border-[#3D3330] bg-[#232120] p-4 shadow-xl">
      <div>
        <p className="font-mono text-[#F0684D] text-[9px] uppercase tracking-[0.2em]">
          Team
        </p>
        <h2 className="mt-1 truncate font-semibold text-[#FFEDD1] text-lg">
          {organization.name}
        </h2>
        <p className="mt-1 text-[#7A6555] text-xs">
          Current: {formatBudget(Number(budget) || 0)}
        </p>
      </div>
      <label className="mt-5 block space-y-1">
        <span className="text-[#9C8272] text-[10px] uppercase tracking-widest">
          Team budget
        </span>
        <input
          className="w-full rounded-lg border border-[#3D3330] bg-[#1A1919] px-3 py-2 text-[#FFEDD1] text-sm outline-none focus:border-[#F0684D]"
          min="0"
          onChange={(event) => setBudget(event.target.value)}
          step="0.01"
          type="number"
          value={budget}
        />
      </label>
      <div className="mt-4 border-[#3D3330] border-t pt-3">
        <p className="text-[#9C8272] text-[10px]">
          All assigned board members will be emailed to review and vote on this
          budget change.
        </p>
      </div>
      {error && <p className="mt-3 text-[10px] text-rose-400">{error}</p>}
      {success && (
        <p className="mt-3 text-[10px] text-emerald-400">{success}</p>
      )}
      <button
        className="mt-3 w-full rounded-lg bg-[#F0684D] px-3 py-2 font-semibold text-white text-xs hover:bg-[#E05538] disabled:cursor-not-allowed disabled:opacity-50"
        disabled={requesting}
        onClick={() => setPermissionDialogOpen(true)}
        type="button"
      >
        {requesting ? "Sending..." : "Request budget approval"}
      </button>
      <BoardPermissionDialog
        onCancel={() => setPermissionDialogOpen(false)}
        onContinue={() => {
          save().catch(() => setError("Unable to request board approval."));
        }}
        open={permissionDialogOpen}
      />
    </section>
  );
}

export function TeamsPanel({
  organizations,
}: {
  organizations: TeamOrganization[];
}) {
  return (
    <div className="flex flex-wrap items-start gap-5">
      {organizations.map((organization) => (
        <BudgetCard key={organization.id} organization={organization} />
      ))}
    </div>
  );
}
