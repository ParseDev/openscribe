import React from "react";
import {
  IconBook2,
  IconPlus,
  IconSearch,
  IconX,
  IconSettings,
  IconFileText,
} from "@tabler/icons-react";
import StatusChip from "./StatusChip";
import { formatRelativeTime } from "../markdown";

export default function Sidebar({
  visits,
  loading,
  selectedId,
  search,
  onSearchChange,
  onSelectVisit,
  onNewVisit,
  onOpenSettings,
  settings,
  catalog,
}) {
  const providerInfo = settings && catalog?.providers?.[settings.provider];
  const providerLabel = providerInfo?.label?.split(" (")[0] || settings?.provider || "Unconfigured";
  const activeModel = settings?.model || providerInfo?.default || "No model";
  const needsKey = providerInfo?.needs_key;
  const ready = providerInfo && (!needsKey || settings?.api_key_set);

  return (
    <aside className="flex h-full w-[300px] shrink-0 flex-col border-r border-line bg-paper">
      {/* Brand + New visit */}
      <div className="border-b border-line px-4 pt-4 pb-3.5">
        <div className="mb-3.5 flex items-center justify-between">
          <a
            href="/"
            className="inline-flex items-center gap-2 text-[15px] font-bold tracking-[-0.02em] text-ink hover:opacity-85"
            title="Back to OpenScribe landing page"
          >
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-deep text-white">
              <IconBook2 size={15} stroke={2} />
            </span>
            <span>OpenScribe</span>
          </a>
          <span className="rounded-md border border-line bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500">
            Local
          </span>
        </div>

        <button
          type="button"
          onClick={onNewVisit}
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-primary px-3.5 py-2 text-[13.5px] font-semibold text-white transition hover:bg-primary-hover focus:outline-none focus:ring-2 focus:ring-sky focus:ring-offset-1 cursor-pointer"
        >
          <IconPlus size={16} stroke={2.2} />
          <span>New visit</span>
        </button>

        {/* Search */}
        <div className="relative mt-3">
          <IconSearch
            size={15}
            stroke={1.9}
            className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-slate-400"
          />
          <input
            type="text"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search visits..."
            aria-label="Search visits"
            className="w-full rounded-lg border border-line bg-white py-1.5 pr-8 pl-8.5 text-[13px] text-ink placeholder:text-slate-400 focus:border-sky focus:outline-none focus:ring-2 focus:ring-sky-soft/60"
          />
          {search && (
            <button
              type="button"
              onClick={() => onSearchChange("")}
              aria-label="Clear search"
              className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-muted hover:text-ink cursor-pointer"
            >
              <IconX size={13} stroke={2} />
            </button>
          )}
        </div>
      </div>

      {/* Visits count header */}
      <div className="flex items-center justify-between px-4 py-2.5">
        <span className="os-eyebrow text-slate-400">Visits</span>
        {!loading && (
          <span className="text-[11px] font-medium text-slate-400">
            {visits.length}
          </span>
        )}
      </div>

      {/* Visits list */}
      <div className="os-scroll flex-1 overflow-y-auto px-2.5 pb-3" role="list" aria-label="Visits">
        {loading ? (
          <div className="space-y-2 px-1.5 pt-1">
            {[0, 1, 2, 3].map((i) => (
              <div
                key={i}
                className="animate-pulse rounded-xl border border-line bg-white p-3"
              >
                <div className="h-3.5 w-2/3 rounded bg-slate-200/80" />
                <div className="mt-2 h-2.5 w-1/2 rounded bg-slate-100" />
                <div className="mt-2.5 h-4 w-16 rounded-full bg-slate-100" />
              </div>
            ))}
          </div>
        ) : visits.length === 0 ? (
          <div className="mx-1.5 mt-4 rounded-xl border border-dashed border-line bg-white/70 px-4 py-6 text-center">
            <IconFileText size={20} stroke={1.6} className="mx-auto text-slate-400" />
            <p className="mt-2 text-[13px] font-medium text-ink">
              {search ? "No matching visits" : "No visits yet"}
            </p>
            <p className="mt-1 text-[12px] text-slate-500">
              {search
                ? "Try a different patient, clinician, or specialty."
                : "Create a visit to record or paste a transcript."}
            </p>
          </div>
        ) : (
          <div className="space-y-1">
            {visits.map((visit) => {
              const active = visit.id === selectedId;
              return (
                <button
                  key={visit.id}
                  type="button"
                  onClick={() => onSelectVisit(visit.id)}
                  data-visit-id={visit.id}
                  className={`group w-full rounded-xl border px-3 py-2.5 text-left transition cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-sky ${
                    active
                      ? "border-[#c7d9fc] bg-[#f3f7ff]"
                      : "border-transparent bg-transparent hover:border-line hover:bg-white"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span
                      className={`truncate text-[13.5px] font-semibold leading-snug ${
                        active ? "text-primary" : "text-ink"
                      }`}
                    >
                      {visit.patient_name}
                    </span>
                    <StatusChip status={visit.status} />
                  </div>

                  <div className="mt-1 flex items-center justify-between gap-2 text-[12px] text-slate-500">
                    <span className="truncate">
                      {[visit.provider_name, visit.specialty].filter(Boolean).join(" · ") ||
                        "General visit"}
                    </span>
                    <span className="shrink-0 text-[11px] text-slate-400">
                      {formatRelativeTime(visit.occurred_at)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottom provider summary */}
      <div className="border-t border-line bg-paper px-3.5 py-2.5">
        <button
          type="button"
          onClick={onOpenSettings}
          className="flex w-full items-center justify-between gap-2 rounded-lg border border-line bg-white px-2.5 py-2 text-left transition hover:border-[#c7d9fc] cursor-pointer"
        >
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  ready ? "bg-success-soft" : "bg-accent"
                }`}
              />
              <span className="truncate text-[12px] font-semibold text-ink">
                {providerLabel}
              </span>
            </div>
            <p className="mt-0.5 truncate pl-3.5 font-mono text-[11px] text-slate-500">
              {ready ? activeModel : "Configure API key"}
            </p>
          </div>
          <IconSettings size={15} stroke={1.8} className="shrink-0 text-slate-400" />
        </button>
      </div>
    </aside>
  );
}
