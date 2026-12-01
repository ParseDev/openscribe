import React from "react";

const STATUS_STYLES = {
  draft: {
    label: "Draft",
    classes: "bg-muted text-slate-600 border-line",
    dot: "bg-slate-400",
  },
  in_review: {
    label: "In review",
    classes: "bg-[#fef5ea] text-[#9a5514] border-[#f4d7b6]",
    dot: "bg-accent",
  },
  done: {
    label: "Done",
    classes: "bg-[#edf7f2] text-success border-[#c4e4d3]",
    dot: "bg-success",
  },
};

export default function StatusChip({ status }) {
  const cfg = STATUS_STYLES[status] || STATUS_STYLES.draft;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-none ${cfg.classes}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${cfg.dot}`} aria-hidden="true" />
      {cfg.label}
    </span>
  );
}
