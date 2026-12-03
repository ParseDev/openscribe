import React from "react";
import {
  IconCalendar,
  IconCircleDot,
  IconCpu,
  IconLayoutGrid,
  IconStethoscope,
  IconTrash,
  IconUser,
} from "@tabler/icons-react";
import Combobox from "./Combobox";
import PatientPicker from "./PatientPicker";
import SPECIALTIES from "../specialties";

// Read as plain text until hovered or focused.
const quietField =
  "py-1.5! pl-9! text-[13.5px]! border-transparent! bg-transparent! hover:bg-muted! focus:border-sky! focus:bg-white!";

const rowClass =
  "flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-[13.5px] text-ink transition hover:bg-muted";

function Card({ title, children }) {
  return (
    <section className="rounded-2xl border border-line bg-white/70 p-3">
      <h2 className="mb-1.5 px-2 text-[14px] font-semibold tracking-[-0.01em] text-ink">{title}</h2>
      <div className="space-y-0.5">{children}</div>
    </section>
  );
}

function toLocalInput(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

const STATUS_LABELS = { draft: "Draft", in_review: "In review", done: "Done" };
const STATUS_DOT = { draft: "text-slate-400", in_review: "text-accent", done: "text-success-soft" };

// Right-hand details of a visit: who, when, and how the note is written.
export default function VisitRail({
  visit,
  disabled,
  clinicianOptions,
  templatesMap,
  templateKey,
  onTemplateChange,
  onFields,
  onAttachPatient,
  onCreatePatient,
  onDetachPatient,
  confirmDelete,
  onAskDelete,
  onCancelDelete,
  onDelete,
}) {
  const setField = (key) => (next) => {
    if ((next || null) !== (visit[key] || null)) onFields({ [key]: next || null });
  };

  return (
    <div className="space-y-3">
      <Card title="Session">
        <PatientPicker
          variant="row"
          visit={visit}
          disabled={disabled}
          onAttach={onAttachPatient}
          onCreate={onCreatePatient}
          onDetach={onDetachPatient}
        />

        <label className={`${rowClass} relative cursor-pointer`}>
          <IconCalendar size={17} stroke={1.7} className="shrink-0 text-slate-500" />
          <input
            type="datetime-local"
            aria-label="Visit date"
            disabled={disabled}
            value={toLocalInput(visit.occurred_at)}
            onChange={(e) => {
              const date = new Date(e.target.value);
              if (!Number.isNaN(date.getTime())) onFields({ occurred_at: date.toISOString() });
            }}
            className="min-w-0 flex-1 bg-transparent text-[13.5px] text-ink focus:outline-none"
          />
        </label>

        <Combobox
          key={`clinician-${visit.id}`}
          ariaLabel="Clinician"
          placeholder="Add clinician"
          value={visit.provider_name || ""}
          options={clinicianOptions}
          allowCustom
          disabled={disabled}
          emptyMessage="Type a clinician name"
          icon={<IconUser size={17} stroke={1.7} className="text-slate-500" />}
          inputClassName={quietField}
          chevron={false}
          onChange={setField("provider_name")}
        />

        <Combobox
          key={`specialty-${visit.id}`}
          ariaLabel="Specialty"
          placeholder="Add specialty"
          value={visit.specialty || ""}
          options={SPECIALTIES}
          allowCustom
          disabled={disabled}
          icon={<IconStethoscope size={17} stroke={1.7} className="text-slate-500" />}
          inputClassName={quietField}
          chevron={false}
          onChange={setField("specialty")}
        />

        <label className={`${rowClass} cursor-pointer`}>
          <IconCircleDot size={17} stroke={2} className={`shrink-0 ${STATUS_DOT[visit.status] || ""}`} />
          <select
            aria-label="Visit status"
            value={visit.status}
            disabled={disabled}
            onChange={(e) => onFields({ status: e.target.value })}
            className="min-w-0 flex-1 cursor-pointer appearance-none bg-transparent text-[13.5px] text-ink focus:outline-none"
          >
            {Object.entries(STATUS_LABELS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </Card>

      <Card title="Note">
        <label className={`${rowClass} cursor-pointer`}>
          <IconLayoutGrid size={17} stroke={1.7} className="shrink-0 text-slate-500" />
          <select
            aria-label="Note template"
            value={templateKey}
            disabled={disabled}
            onChange={(e) => onTemplateChange(e.target.value)}
            className="min-w-0 flex-1 cursor-pointer appearance-none bg-transparent text-[13.5px] text-ink focus:outline-none"
          >
            {Object.entries(templatesMap).map(([key, meta]) => (
              <option key={key} value={key}>
                {meta.label}
              </option>
            ))}
          </select>
        </label>
        {visit.model_used && (
          <div className={`${rowClass} hover:bg-transparent`} data-testid="model-badge-row">
            <IconCpu size={17} stroke={1.7} className="shrink-0 text-slate-500" />
            <span data-testid="model-badge" className="truncate font-mono text-[12px] text-slate-600">
              {visit.model_used}
            </span>
          </div>
        )}
      </Card>

      <div className="px-1">
        {confirmDelete ? (
          <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-[12.5px]">
            <span className="flex-1 text-red-700">Delete this visit?</span>
            <button type="button" onClick={onDelete} className="font-semibold text-red-700 hover:underline cursor-pointer">
              Delete
            </button>
            <button type="button" onClick={onCancelDelete} className="text-slate-600 hover:underline cursor-pointer">
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onAskDelete}
            disabled={disabled}
            aria-label="Delete visit"
            className={`${rowClass} text-slate-500 hover:bg-red-50 hover:text-red-700 disabled:opacity-40 cursor-pointer`}
          >
            <IconTrash size={17} stroke={1.7} className="shrink-0" />
            Delete visit
          </button>
        )}
      </div>
    </div>
  );
}
