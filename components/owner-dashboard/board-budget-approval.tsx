"use client";

import { useState } from "react";

type VoteDecision = "approved" | "rejected";
type RequestStatus = "pending" | "approved" | "rejected" | "expired";

export function BoardBudgetApproval({
  requestId,
  organizationName,
  requesterName,
  proposedBudget,
  expiresAt,
  initialStatus,
  initialVote,
  initialApprovals,
  initialRejections,
  requiredApprovals,
  canVote,
}: {
  requestId: string;
  organizationName: string;
  requesterName: string;
  proposedBudget: number;
  expiresAt: string;
  initialStatus: RequestStatus;
  initialVote: VoteDecision | null;
  initialApprovals: number;
  initialRejections: number;
  requiredApprovals: number;
  canVote: boolean;
}) {
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState(initialStatus);
  const [vote, setVote] = useState(initialVote);
  const [approvals, setApprovals] = useState(initialApprovals);
  const [rejections, setRejections] = useState(initialRejections);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const submitVote = async (decision: VoteDecision) => {
    if (submitting || status !== "pending" || vote) {
      return;
    }
    if (decision === "approved" && !password) {
      setError("Enter your board password to sign the approval.");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch("/api/board-budget-votes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId,
          decision,
          ...(decision === "approved" ? { password } : {}),
        }),
      });
      const result = (await response.json().catch(() => null)) as {
        status?: RequestStatus;
        approvals?: number;
        rejections?: number;
        requiredApprovals?: number;
        error?: string;
      } | null;
      if (!(response.ok && result?.status)) {
        setError(result?.error ?? "Unable to record your board decision.");
        return;
      }

      setVote(decision);
      setStatus(result.status);
      setApprovals(result.approvals ?? approvals);
      setRejections(result.rejections ?? rejections);
      setPassword("");
    } catch {
      setError("Unable to record your board decision. Check your connection.");
    } finally {
      setSubmitting(false);
    }
  };

  const formattedBudget = new Intl.NumberFormat("en-NL", {
    style: "currency",
    currency: "EUR",
  }).format(proposedBudget);
  const formattedExpiry = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(expiresAt));

  return (
    <section className="mx-auto w-full max-w-2xl rounded-2xl border border-[#3D3330] bg-[#232120] p-6 text-[#FFEDD1] shadow-xl">
      <p className="font-mono text-[#F0684D] text-xs uppercase tracking-[0.2em]">
        Board budget decision
      </p>
      <h2 className="mt-2 font-semibold text-2xl">{organizationName}</h2>
      <p className="mt-4 text-[#C9B9A8] text-sm">
        {requesterName} proposed a budget of{" "}
        <strong className="text-[#FFEDD1]">{formattedBudget}</strong>.
      </p>
      <p className="mt-2 text-[#9C8272] text-xs">
        A majority of assigned board members must approve before this change is
        applied. This request expires {formattedExpiry}.
      </p>

      <div className="mt-5 rounded-xl border border-[#3D3330] bg-[#1A1919] p-4">
        <p className="text-sm">
          Approvals: {approvals}/{requiredApprovals}
        </p>
        <p className="mt-1 text-sm">Rejections: {rejections}</p>
        {status !== "pending" && (
          <p className="mt-3 font-semibold text-sm capitalize">
            Request {status}
          </p>
        )}
        {vote && (
          <p className="mt-2 text-[#C9B9A8] text-sm">
            You {vote} this request.
          </p>
        )}
      </div>

      {status === "pending" && !vote && canVote && (
        <div className="mt-5 space-y-3">
          <label className="block space-y-1 text-sm">
            <span>Your board password (required to approve)</span>
            <input
              autoComplete="current-password"
              className="w-full rounded-lg border border-[#3D3330] bg-[#1A1919] px-3 py-2 text-[#FFEDD1] outline-none focus:border-[#F0684D]"
              onChange={(event) => setPassword(event.target.value)}
              type="password"
              value={password}
            />
          </label>
          <p className="text-[#9C8272] text-xs">
            Your password is checked to verify your approval and is not stored
            with your vote.
          </p>
          <div className="flex flex-wrap gap-3">
            <button
              className="rounded-lg bg-emerald-700 px-4 py-2 font-semibold text-sm hover:bg-emerald-600 disabled:opacity-50"
              disabled={submitting}
              onClick={() => submitVote("approved")}
              type="button"
            >
              {submitting ? "Submitting..." : "Approve and sign"}
            </button>
            <button
              className="rounded-lg border border-[#F0684D] px-4 py-2 font-semibold text-[#F08A75] text-sm hover:bg-[#F0684D]/10 disabled:opacity-50"
              disabled={submitting}
              onClick={() => submitVote("rejected")}
              type="button"
            >
              Reject
            </button>
          </div>
        </div>
      )}

      {error && (
        <p className="mt-4 text-rose-400 text-sm" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
