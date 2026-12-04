import React, { useState } from "react";
import { IconCopy, IconPencil, IconTrash } from "@tabler/icons-react";
import Combobox from "./Combobox";
import TemplateModal from "./TemplateModal";
import { deleteNoteTemplate } from "../api";

export const isCustomTemplate = (key) => String(key || "").startsWith("custom:");

// Type-ahead over the built-in and the account's own note templates, ending
// with "+ Create new template". Custom rows can be edited or deleted (with a
// confirm) in place; built-in rows can be duplicated into a new template.
//
// onSaved(template, { created }) and onDeleted(key, result) let the owner
// refresh the catalog; a newly created template is also picked (onChange).
export default function TemplatePicker({
  id,
  templatesMap,
  value,
  onChange,
  onSaved,
  onDeleted,
  disabled = false,
  ariaLabel = "Note template",
  icon = null,
  inputClassName = "",
  chevron = true,
}) {
  // { template } | null. No template, or one without a key (a duplicated
  // built-in), creates a new template; a custom template with its key edits it.
  const [editor, setEditor] = useState(null);
  const [confirmKey, setConfirmKey] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  const options = Object.entries(templatesMap || {}).map(([key, meta]) => ({
    value: key,
    label: meta.label || key,
    hint: isCustomTemplate(key) ? "Custom" : undefined,
    key,
  }));

  const remove = async (key) => {
    setDeleting(true);
    setDeleteError("");
    try {
      const result = await deleteNoteTemplate(key);
      setConfirmKey(null);
      onDeleted?.(key, result);
    } catch (err) {
      setDeleteError(err.message || "Could not delete the template.");
    } finally {
      setDeleting(false);
    }
  };

  const actions = (option) => {
    const label = option.label;
    if (!isCustomTemplate(option.key)) {
      const { builtin: _builtin, ...meta } = templatesMap[option.key] || {};
      return (
        <button
          type="button"
          aria-label={`Duplicate ${label}`}
          title="Duplicate as a new template"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setEditor({ template: { ...meta, label: `${label} (copy)` } })}
          className="rounded-md p-1 text-slate-400 hover:bg-white hover:text-ink cursor-pointer"
        >
          <IconCopy size={14} stroke={1.8} />
        </button>
      );
    }
    if (confirmKey === option.key) {
      return (
        <span className="flex items-center gap-1.5 text-[12px]" data-testid="template-delete-confirm">
          <span className="text-red-700">{deleteError || "Delete?"}</span>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => remove(option.key)}
            disabled={deleting}
            className="rounded-md px-1.5 py-0.5 font-semibold text-red-700 hover:bg-red-50 cursor-pointer"
          >
            {deleting ? "Deleting…" : "Delete"}
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setConfirmKey(null);
              setDeleteError("");
            }}
            className="rounded-md px-1.5 py-0.5 text-slate-600 hover:bg-muted cursor-pointer"
          >
            Keep
          </button>
        </span>
      );
    }
    return (
      <>
        <button
          type="button"
          aria-label={`Edit ${label}`}
          title="Edit"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setEditor({ template: { ...templatesMap[option.key], key: option.key } })}
          className="rounded-md p-1 text-slate-400 hover:bg-white hover:text-ink cursor-pointer"
        >
          <IconPencil size={14} stroke={1.8} />
        </button>
        <button
          type="button"
          aria-label={`Delete ${label}`}
          title="Delete"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setDeleteError("");
            setConfirmKey(option.key);
          }}
          className="rounded-md p-1 text-slate-400 hover:bg-white hover:text-red-700 cursor-pointer"
        >
          <IconTrash size={14} stroke={1.8} />
        </button>
      </>
    );
  };

  return (
    <>
      <Combobox
        id={id}
        ariaLabel={ariaLabel}
        value={value}
        options={options}
        disabled={disabled}
        icon={icon}
        chevron={chevron}
        inputClassName={inputClassName}
        emptyMessage="No template with that name"
        onChange={(next) => next && onChange?.(next)}
        onClose={() => {
          setConfirmKey(null);
          setDeleteError("");
        }}
        renderOptionActions={actions}
        footerAction={{ label: "Create new template", onSelect: () => setEditor({ template: null }) }}
      />
      {editor && (
        <TemplateModal
          template={editor.template}
          onClose={() => setEditor(null)}
          onSaved={(saved) => {
            const created = !editor.template?.key;
            setEditor(null);
            onSaved?.(saved, { created });
            if (created) onChange?.(saved.key);
          }}
        />
      )}
    </>
  );
}
