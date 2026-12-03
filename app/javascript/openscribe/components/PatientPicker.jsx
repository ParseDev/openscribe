import React, { useEffect, useId, useRef, useState } from "react";
import { IconArrowLeft, IconCheck, IconPlus, IconSearch, IconUserCircle, IconUserMinus } from "@tabler/icons-react";
import { fetchPatients } from "../api";

// Dashed circle shown while a visit has no patient.
function EmptyAvatar({ size = 20 }) {
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size }}
      className="inline-block shrink-0 rounded-full border-[1.5px] border-dashed border-slate-400"
    />
  );
}

// The patient of a visit. Clicking opens a popover: search the user's
// patients, or create a new one. `variant` is "chip" (visit toolbar) or
// "row" (session details).
export default function PatientPicker({
  visit,
  onAttach,
  onCreate,
  onDetach,
  disabled,
  autoOpen = false,
  variant = "chip",
}) {
  const [open, setOpen] = useState(autoOpen);
  const rootRef = useRef(null);
  const hasPatient = Boolean(visit.patient_name);

  useEffect(() => {
    if (!open) return;
    const onDown = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const trigger =
    variant === "chip" ? (
      <button
        type="button"
        data-testid="patient-picker"
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`inline-flex max-w-[280px] min-w-0 items-center gap-2 rounded-xl px-3 py-1.5 text-[14px] font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky disabled:opacity-60 cursor-pointer ${
          open ? "bg-white shadow-sm" : "hover:bg-white/70"
        } ${hasPatient ? "text-ink" : "text-slate-600"}`}
      >
        {hasPatient ? (
          <IconUserCircle size={20} stroke={1.7} className="shrink-0 text-primary" />
        ) : (
          <EmptyAvatar />
        )}
        <span className="truncate">{hasPatient ? visit.patient_name : "Add patient"}</span>
      </button>
    ) : (
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={hasPatient ? `Patient: ${visit.patient_name}` : "Add patient"}
        className="flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13.5px] transition hover:bg-muted disabled:opacity-60 cursor-pointer"
      >
        {hasPatient ? (
          <IconUserCircle size={17} stroke={1.7} className="shrink-0 text-slate-500" />
        ) : (
          <EmptyAvatar size={17} />
        )}
        <span className={`truncate ${hasPatient ? "font-medium text-ink" : "text-slate-600"}`}>
          {hasPatient ? visit.patient_name : "Add patient"}
        </span>
      </button>
    );

  return (
    <div ref={rootRef} className="relative min-w-0">
      {trigger}
      {open && (
        <PatientPopover
          visit={visit}
          placement={
            variant === "chip"
              ? "left-0 w-[min(340px,calc(100vw-2rem))]"
              : // The details rail is narrow and scrolls (overflow clips), so match the row width.
                "inset-x-0"
          }
          onClose={() => setOpen(false)}
          onAttach={onAttach}
          onCreate={onCreate}
          onDetach={onDetach}
        />
      )}
    </div>
  );
}

function PatientPopover({ visit, placement, onClose, onAttach, onCreate, onDetach }) {
  const listId = useId();
  const [query, setQuery] = useState("");
  const [patients, setPatients] = useState(null);
  const [active, setActive] = useState(0);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const listRef = useRef(null);

  useEffect(() => {
    if (creating) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetchPatients(query, controller.signal)
        .then((list) => {
          if (!controller.signal.aborted) setPatients(list);
        })
        .catch(() => {});
    }, query ? 150 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, creating]);

  // Results can lag the typed text; filter locally too so Enter never picks
  // a row from an older query.
  const q = query.trim().toLowerCase();
  const matches = (patients || []).filter((p) => !q || p.name.toLowerCase().includes(q));
  const exact = matches.some((p) => p.name.toLowerCase() === q);
  const rows = [
    ...matches.map((patient) => ({ kind: "patient", patient })),
    ...(exact ? [] : [{ kind: "create" }]),
  ];

  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const run = async (action) => {
    setBusy(true);
    try {
      await action();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const pick = (row) => {
    if (!row || busy) return;
    if (row.kind === "patient") {
      if (row.patient.id === visit.patient_id) return onClose();
      return run(() => onAttach(row.patient.id));
    }
    if (query.trim()) return run(() => onCreate(query.trim()));
    setCreating(true);
  };

  const escape = (event) => {
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };

  const onKeyDown = (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((i) => Math.min(i + 1, rows.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      pick(rows[active]);
    } else if (event.key === "Escape") {
      escape(event);
    }
  };

  return (
    <div
      role="dialog"
      aria-label="Choose patient"
      className={`absolute top-full ${placement} z-40 mt-1.5 overflow-hidden rounded-2xl border border-line bg-white shadow-xl`}
    >
      {creating ? (
        <form
          className="p-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (newName.trim()) run(() => onCreate(newName.trim()));
          }}
        >
          <div className="mb-2.5 flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setCreating(false)}
              aria-label="Back to search"
              className="rounded-md p-1 text-slate-400 hover:bg-muted hover:text-ink cursor-pointer"
            >
              <IconArrowLeft size={15} stroke={2} />
            </button>
            <span className="text-[13.5px] font-semibold text-ink">New patient</span>
          </div>
          <input
            autoFocus
            aria-label="Patient name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && escape(e)}
            placeholder="Full name"
            className="w-full rounded-lg border border-line bg-white px-3 py-2 text-[14px] text-ink placeholder:text-slate-400 focus:border-sky focus:outline-none focus:ring-2 focus:ring-sky-soft/70"
          />
          <button
            type="submit"
            disabled={!newName.trim() || busy}
            className="mt-2.5 w-full rounded-lg bg-primary px-3 py-2 text-[13.5px] font-semibold text-white transition hover:bg-primary-hover disabled:opacity-50 cursor-pointer"
          >
            {busy ? "Creating…" : "Create patient"}
          </button>
        </form>
      ) : (
        <>
          <div className="flex items-center gap-2.5 border-b border-line px-3.5">
            <IconSearch size={16} stroke={1.9} className="shrink-0 text-slate-400" />
            <input
              autoFocus
              role="combobox"
              aria-label="Search patients"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={rows[active] ? `${listId}-${active}` : undefined}
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder="Search patients"
              className="w-full bg-transparent py-3 text-[14px] text-ink placeholder:text-slate-400 focus:outline-none"
            />
          </div>
          <ul ref={listRef} id={listId} role="listbox" aria-label="Patients" className="os-scroll max-h-72 overflow-y-auto p-1.5">
            {rows.map((row, index) => (
              <li
                key={row.kind === "patient" ? row.patient.id : "create"}
                id={`${listId}-${index}`}
                data-index={index}
                role="option"
                aria-selected={index === active}
                onMouseMove={() => setActive(index)}
                onClick={() => pick(row)}
                className={`flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13.5px] ${
                  index === active ? "bg-muted" : ""
                } ${row.kind === "create" ? "font-semibold text-ink" : "text-slate-700"}`}
              >
                {row.kind === "patient" ? (
                  <>
                    <IconUserCircle size={17} stroke={1.6} className="shrink-0 text-slate-400" />
                    <span className="min-w-0 flex-1 truncate">{row.patient.name}</span>
                    {row.patient.id === visit.patient_id && (
                      <IconCheck size={15} stroke={2.2} className="shrink-0 text-primary" />
                    )}
                  </>
                ) : (
                  <>
                    <IconPlus size={16} stroke={2.1} className="shrink-0" />
                    <span className="min-w-0 flex-1 truncate">
                      {query.trim() ? `Create new patient “${query.trim()}”` : "Create new patient"}
                    </span>
                  </>
                )}
              </li>
            ))}
          </ul>
          {visit.patient_id && (
            <div className="border-t border-line p-1.5">
              <button
                type="button"
                onClick={() => run(onDetach)}
                disabled={busy}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] text-slate-500 hover:bg-red-50 hover:text-red-700 cursor-pointer"
              >
                <IconUserMinus size={16} stroke={1.9} />
                Remove patient from this visit
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
