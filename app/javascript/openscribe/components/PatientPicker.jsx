import React, { useCallback, useEffect, useRef, useState } from "react";
import { IconChevronDown, IconUserMinus, IconUserPlus } from "@tabler/icons-react";
import Combobox from "./Combobox";
import { fetchPatients } from "../api";

// Visit title: shows the attached patient, or "Add patient". Opens a
// type-ahead over the user's patients with a "Create patient" row.
export default function PatientPicker({ visit, onAttach, onCreate, onDetach, disabled, autoOpen = false }) {
  const [open, setOpen] = useState(autoOpen);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const loadOptions = useCallback(
    (query, signal) =>
      fetchPatients(query, signal).then((patients) =>
        patients.map((patient) => ({ value: patient.id, label: patient.name }))
      ),
    []
  );

  const run = async (action) => {
    setBusy(true);
    try {
      await action();
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const hasPatient = Boolean(visit.patient_name);

  return (
    <div ref={rootRef} className="relative -ml-1.5 min-w-0">
      <h1 className="min-w-0 text-[23px] font-bold leading-tight tracking-[-0.025em]">
        <button
          type="button"
          data-testid="patient-picker"
          onClick={() => setOpen((o) => !o)}
          disabled={disabled}
          aria-haspopup="dialog"
          aria-expanded={open}
          title={hasPatient ? "Change patient" : "Attach or create a patient"}
          className="group inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-lg px-1.5 py-0.5 text-left transition hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-sky disabled:cursor-default disabled:hover:bg-transparent cursor-pointer"
        >
          {hasPatient ? (
            <span className="min-w-0 truncate text-ink">{visit.patient_name}</span>
          ) : (
            <span className="inline-flex items-center gap-2 whitespace-nowrap text-slate-400">
              <IconUserPlus size={22} stroke={1.9} />
              Add patient
            </span>
          )}
          <IconChevronDown
            size={16}
            stroke={2}
            className="shrink-0 text-slate-400 opacity-60 transition group-hover:opacity-100"
          />
        </button>
      </h1>

      {open && (
        <div
          role="dialog"
          aria-label="Choose patient"
          className="absolute top-full left-0 z-40 mt-1.5 w-[min(340px,calc(100vw-2rem))] rounded-xl border border-line bg-white p-2 shadow-xl"
        >
          <Combobox
            inline
            autoFocus
            ariaLabel="Search patients"
            placeholder="Search or create a patient…"
            value={visit.patient_id}
            loadOptions={loadOptions}
            disabled={busy}
            emptyMessage="No patients yet. Type a name to create one."
            createLabel={(name) => `Create patient “${name}”`}
            onChange={(patientId) => {
              if (patientId === visit.patient_id) return setOpen(false);
              run(() => onAttach(patientId));
            }}
            onCreate={(name) => run(() => onCreate(name))}
            onClose={() => setOpen(false)}
          />
          {hasPatient && (
            <div className="mt-1 border-t border-line pt-1">
              <button
                type="button"
                onClick={() => run(onDetach)}
                disabled={busy}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] text-slate-500 hover:bg-red-50 hover:text-red-700 cursor-pointer"
              >
                <IconUserMinus size={14} stroke={2} />
                Remove patient from this visit
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
