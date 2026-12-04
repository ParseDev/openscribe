import React, { useId, useRef, useState } from "react";
import {
  IconArrowDown,
  IconArrowUp,
  IconListDetails,
  IconPlus,
  IconSparkles,
  IconTrash,
  IconX,
} from "@tabler/icons-react";
import Modal from "./Modal";
import { createNoteTemplate, draftNoteTemplate, updateNoteTemplate } from "../api";

// Same limits as NoteTemplate on the server; the server checks them again.
export const LIMITS = { name: 80, visitPrompt: 4000, sections: 30, title: 80, prompt: 2000, description: 2000 };

const fieldClass =
  "w-full rounded-lg border bg-white px-3 py-2 text-[14px] text-ink placeholder:text-slate-400 focus:border-sky focus:outline-none focus:ring-2 focus:ring-sky-soft/70";
const border = (error) => (error ? "border-red-300" : "border-line");

let sectionIds = 0;
const blankSection = () => ({ id: `s${(sectionIds += 1)}`, title: "", prompt: "" });
const withIds = (sections) =>
  (sections || []).map((s) => ({ id: `s${(sectionIds += 1)}`, title: s.title || "", prompt: s.prompt || "" }));

// Client-side checks, keyed like the server's field errors.
export function validateTemplate({ name, visitPrompt, sections }) {
  const errors = {};
  if (!name.trim()) errors.name = "Give the template a name.";
  else if (name.trim().length > LIMITS.name) errors.name = `Keep the name under ${LIMITS.name} characters.`;
  if (visitPrompt.length > LIMITS.visitPrompt) {
    errors.visit_prompt = `Keep the visit instructions under ${LIMITS.visitPrompt} characters.`;
  }
  if (sections.length === 0) errors.sections = "Add at least one section.";
  else if (sections.length > LIMITS.sections) errors.sections = `Use at most ${LIMITS.sections} sections.`;
  sections.forEach((section, index) => {
    if (!section.title.trim()) errors[`sections.${index}.title`] = "Give this section a title.";
    else if (section.title.trim().length > LIMITS.title) {
      errors[`sections.${index}.title`] = `Keep section titles under ${LIMITS.title} characters.`;
    }
    if (section.prompt.length > LIMITS.prompt) {
      errors[`sections.${index}.prompt`] = `Keep section instructions under ${LIMITS.prompt} characters.`;
    }
  });
  return errors;
}

function FieldError({ id, children }) {
  if (!children) return null;
  return (
    <p id={id} className="mt-1 text-[12px] font-medium text-red-700">
      {children}
    </p>
  );
}

function Counter({ value, max }) {
  const near = value > max * 0.9;
  return <span className={`text-[11.5px] ${near ? "text-red-600" : "text-slate-400"}`}>{value}/{max}</span>;
}

function Tab({ active, onClick, icon, children, testId }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      data-testid={testId}
      onClick={onClick}
      className={`inline-flex flex-1 items-center justify-center gap-2 rounded-lg px-3 py-1.5 text-[13.5px] font-semibold transition cursor-pointer ${
        active ? "bg-white text-ink shadow-sm ring-1 ring-line" : "text-slate-500 hover:text-ink"
      }`}
    >
      {icon}
      {children}
    </button>
  );
}

// Create or edit a note template. New templates start on "Create with AI"
// (describe it, get an editable draft) or "Build manually"; nothing is saved
// until Save. A template without a key (a duplicated built-in) is a new
// template that starts filled in, on the manual tab.
export default function TemplateModal({ template, onClose, onSaved }) {
  const editing = Boolean(template?.key);
  const uid = useId();
  const [tab, setTab] = useState(template ? "manual" : "ai");
  const [name, setName] = useState(template?.label || "");
  const [visitPrompt, setVisitPrompt] = useState(template?.visit_prompt || "");
  const [sections, setSections] = useState(() =>
    template?.sections?.length ? withIds(template.sections) : [blankSection()]
  );
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);

  const [description, setDescription] = useState("");
  const [example, setExample] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [draftError, setDraftError] = useState("");
  const [drafted, setDrafted] = useState(false);
  const listRef = useRef(null);

  const titleId = `${uid}-title`;

  const clearError = (key) => {
    if (errors[key] || formError) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setFormError("");
    }
  };

  const updateSection = (index, patch) => {
    setSections((prev) => prev.map((s, i) => (i === index ? { ...s, ...patch } : s)));
    Object.keys(patch).forEach((field) => clearError(`sections.${index}.${field}`));
  };

  // Reordering or removing shifts indices, so per-section errors are stale.
  const dropSectionErrors = () =>
    setErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => !k.startsWith("sections."))));

  const move = (index, delta) => {
    setSections((prev) => {
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(index + delta, 0, item);
      return next;
    });
    dropSectionErrors();
  };

  const remove = (index) => {
    setSections((prev) => prev.filter((_, i) => i !== index));
    dropSectionErrors();
  };

  const addSection = () => {
    if (sections.length >= LIMITS.sections) return;
    setSections((prev) => [...prev, blankSection()]);
    clearError("sections");
    requestAnimationFrame(() => {
      const inputs = listRef.current?.querySelectorAll("input[data-section-title]");
      inputs?.[inputs.length - 1]?.focus();
    });
  };

  // Submit events bubble through the React tree into an enclosing form
  // (Settings), so stop them here.
  const handleDraft = async (event) => {
    event?.preventDefault();
    event?.stopPropagation();
    if (!description.trim()) {
      setDraftError("Describe the note you want first.");
      return;
    }
    setDrafting(true);
    setDraftError("");
    try {
      const draft = await draftNoteTemplate({ description: description.trim(), example: example.trim() });
      setName(draft.name || "");
      setVisitPrompt(draft.visit_prompt || "");
      setSections(draft.sections?.length ? withIds(draft.sections) : [blankSection()]);
      setErrors({});
      setFormError("");
      setDrafted(true);
      setTab("manual");
    } catch (err) {
      setDraftError(err.message || "Could not draft a template. Try again or build it manually.");
    } finally {
      setDrafting(false);
    }
  };

  const handleSave = async (event) => {
    event?.preventDefault();
    event?.stopPropagation();
    const local = validateTemplate({ name, visitPrompt, sections });
    if (Object.keys(local).length) {
      setErrors(local);
      setFormError("Fix the highlighted fields.");
      return;
    }
    setSaving(true);
    setFormError("");
    const payload = {
      name: name.trim(),
      visit_prompt: visitPrompt.trim(),
      sections: sections.map((s) => ({ title: s.title.trim(), prompt: s.prompt.trim() })),
    };
    try {
      const saved = editing ? await updateNoteTemplate(template.key, payload) : await createNoteTemplate(payload);
      onSaved?.(saved);
    } catch (err) {
      const fieldErrors = err.data?.errors || {};
      setErrors(fieldErrors);
      setFormError(fieldErrors.base || err.message || "Could not save the template.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal titleId={titleId} onClose={onClose}>
      <div
        data-testid="template-modal"
        className="flex max-h-full w-full max-w-2xl flex-col rounded-2xl border border-line bg-paper shadow-xl"
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-4 sm:px-6">
          <div>
            <h2 id={titleId} className="text-xl font-bold tracking-[-0.02em] text-ink">
              {editing ? "Edit template" : "New note template"}
            </h2>
            <p className="mt-0.5 text-[12.5px] text-slate-500">
              {editing
                ? "Changes apply to notes you create from now on."
                : "Describe it and let AI draft it, or write the sections yourself."}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-muted hover:text-ink cursor-pointer"
          >
            <IconX size={18} stroke={1.9} />
          </button>
        </div>

        {!editing && (
          <div className="px-5 pt-4 sm:px-6">
            <div role="tablist" aria-label="How to create the template" className="flex gap-1 rounded-xl bg-muted p-1">
              <Tab
                active={tab === "ai"}
                onClick={() => setTab("ai")}
                testId="template-tab-ai"
                icon={<IconSparkles size={15} stroke={1.9} className="text-primary" />}
              >
                Create with AI
              </Tab>
              <Tab
                active={tab === "manual"}
                onClick={() => setTab("manual")}
                testId="template-tab-manual"
                icon={<IconListDetails size={15} stroke={1.9} />}
              >
                {drafted ? "Review draft" : "Build manually"}
              </Tab>
            </div>
          </div>
        )}

        {tab === "ai" ? (
          <form onSubmit={handleDraft} className="os-scroll flex-1 space-y-4 overflow-y-auto px-5 py-5 sm:px-6">
            <div>
              <label htmlFor={`${uid}-desc`} className="mb-1.5 block text-[13px] font-semibold text-ink">
                What kind of note do you want?
              </label>
              <textarea
                id={`${uid}-desc`}
                data-testid="template-ai-description"
                rows={4}
                autoFocus
                value={description}
                maxLength={LIMITS.description}
                onChange={(e) => {
                  setDescription(e.target.value);
                  setDraftError("");
                }}
                placeholder="e.g. A follow-up note for diabetes visits: interval history, glucose log review, medication changes, foot exam, and a short plan with the next lab date."
                className={`${fieldClass} ${border(draftError && !description.trim())} resize-y leading-relaxed`}
              />
            </div>
            <div>
              <div className="mb-1.5 flex items-baseline justify-between">
                <label htmlFor={`${uid}-example`} className="text-[13px] font-semibold text-ink">
                  Example note <span className="font-normal text-slate-500">(optional)</span>
                </label>
                <Counter value={example.length} max={LIMITS.prompt * 4} />
              </div>
              <textarea
                id={`${uid}-example`}
                data-testid="template-ai-example"
                rows={5}
                value={example}
                maxLength={LIMITS.prompt * 4}
                onChange={(e) => setExample(e.target.value)}
                placeholder="Paste a de-identified note in the layout you like. Its headings become sections."
                className={`${fieldClass} border-line resize-y font-mono text-[12.5px]! leading-relaxed`}
              />
            </div>
            <FieldError>{draftError}</FieldError>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
              <p className="text-[12px] text-slate-500">The draft opens in the editor. Nothing is saved until you save it.</p>
              <button
                type="submit"
                disabled={drafting}
                data-testid="template-ai-draft"
                className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-[13.5px] font-semibold text-white transition hover:bg-primary-hover disabled:opacity-60 cursor-pointer"
              >
                <IconSparkles size={15} stroke={2} />
                {drafting ? "Drafting…" : "Draft template"}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleSave} noValidate className="flex min-h-0 flex-1 flex-col">
            <div ref={listRef} className="os-scroll flex-1 space-y-4 overflow-y-auto px-5 py-5 sm:px-6">
              {drafted && (
                <div
                  data-testid="template-draft-notice"
                  className="flex items-start gap-2 rounded-lg border border-[#c7d9fc] bg-[#eef4ff] px-3 py-2 text-[12.5px] text-primary"
                >
                  <IconSparkles size={14} stroke={2} className="mt-0.5 shrink-0" />
                  <span>AI draft loaded. Review the sections, then save.</span>
                </div>
              )}

              <div>
                <label htmlFor={`${uid}-name`} className="mb-1.5 block text-[13px] font-semibold text-ink">
                  Template name
                </label>
                <input
                  id={`${uid}-name`}
                  data-testid="template-name"
                  type="text"
                  value={name}
                  maxLength={LIMITS.name + 20}
                  onChange={(e) => {
                    setName(e.target.value);
                    clearError("name");
                  }}
                  aria-invalid={Boolean(errors.name)}
                  aria-describedby={errors.name ? `${uid}-name-error` : undefined}
                  placeholder="e.g. Diabetes follow-up"
                  className={`${fieldClass} ${border(errors.name)}`}
                />
                <FieldError id={`${uid}-name-error`}>{errors.name}</FieldError>
              </div>

              <div>
                <div className="mb-1.5 flex items-baseline justify-between">
                  <label htmlFor={`${uid}-visit`} className="text-[13px] font-semibold text-ink">
                    Instructions for the whole visit
                  </label>
                  <Counter value={visitPrompt.length} max={LIMITS.visitPrompt} />
                </div>
                <textarea
                  id={`${uid}-visit`}
                  data-testid="template-visit-prompt"
                  rows={3}
                  value={visitPrompt}
                  onChange={(e) => {
                    setVisitPrompt(e.target.value);
                    clearError("visit_prompt");
                  }}
                  aria-invalid={Boolean(errors.visit_prompt)}
                  placeholder="Applies to every section: tone, length, what to leave out. e.g. Write in short clinical phrases. Use metric units."
                  className={`${fieldClass} ${border(errors.visit_prompt)} resize-y leading-relaxed`}
                />
                <FieldError>{errors.visit_prompt}</FieldError>
              </div>

              <div>
                <div className="mb-2 flex items-baseline justify-between">
                  <span className="text-[13px] font-semibold text-ink">Sections</span>
                  <span className="text-[11.5px] text-slate-400">
                    {sections.length} of {LIMITS.sections}
                  </span>
                </div>
                <ol className="space-y-2.5" data-testid="template-sections">
                  {sections.map((section, index) => {
                    const titleError = errors[`sections.${index}.title`];
                    const promptError = errors[`sections.${index}.prompt`];
                    return (
                      <li
                        key={section.id}
                        data-testid="template-section"
                        className="rounded-xl border border-line bg-white p-3"
                      >
                        <div className="flex items-center gap-2">
                          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-muted text-[12px] font-semibold text-slate-600">
                            {index + 1}
                          </span>
                          <input
                            type="text"
                            data-section-title
                            aria-label={`Section ${index + 1} title`}
                            value={section.title}
                            maxLength={LIMITS.title + 20}
                            onChange={(e) => updateSection(index, { title: e.target.value })}
                            aria-invalid={Boolean(titleError)}
                            placeholder="Section title, e.g. Plan"
                            className={`${fieldClass} ${border(titleError)} py-1.5! font-semibold`}
                          />
                          <div className="flex shrink-0 items-center">
                            <button
                              type="button"
                              aria-label={`Move section ${index + 1} up`}
                              disabled={index === 0}
                              onClick={() => move(index, -1)}
                              className="rounded-md p-1.5 text-slate-400 hover:bg-muted hover:text-ink disabled:opacity-30 cursor-pointer disabled:cursor-default"
                            >
                              <IconArrowUp size={15} stroke={1.9} />
                            </button>
                            <button
                              type="button"
                              aria-label={`Move section ${index + 1} down`}
                              disabled={index === sections.length - 1}
                              onClick={() => move(index, 1)}
                              className="rounded-md p-1.5 text-slate-400 hover:bg-muted hover:text-ink disabled:opacity-30 cursor-pointer disabled:cursor-default"
                            >
                              <IconArrowDown size={15} stroke={1.9} />
                            </button>
                            <button
                              type="button"
                              aria-label={`Remove section ${index + 1}`}
                              disabled={sections.length === 1}
                              onClick={() => remove(index)}
                              className="rounded-md p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-700 disabled:opacity-30 cursor-pointer disabled:cursor-default"
                            >
                              <IconTrash size={15} stroke={1.9} />
                            </button>
                          </div>
                        </div>
                        <FieldError>{titleError}</FieldError>
                        <textarea
                          rows={2}
                          aria-label={`What should section ${index + 1} contain?`}
                          value={section.prompt}
                          onChange={(e) => updateSection(index, { prompt: e.target.value })}
                          aria-invalid={Boolean(promptError)}
                          placeholder="What should this section contain? e.g. Medication changes with doses, then follow-up timing."
                          className={`${fieldClass} ${border(promptError)} mt-2 resize-y text-[13.5px]! leading-relaxed`}
                        />
                        <FieldError>{promptError}</FieldError>
                      </li>
                    );
                  })}
                </ol>
                <FieldError>{errors.sections}</FieldError>
                <button
                  type="button"
                  onClick={addSection}
                  disabled={sections.length >= LIMITS.sections}
                  data-testid="template-add-section"
                  className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg border border-dashed border-line px-3 py-1.5 text-[13px] font-semibold text-primary hover:border-[#c7d9fc] hover:bg-[#eef4ff] disabled:opacity-40 cursor-pointer"
                >
                  <IconPlus size={14} stroke={2.1} />
                  Add section
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3.5 sm:px-6">
              {formError && (
                <p role="alert" data-testid="template-form-error" className="mr-auto text-[12.5px] font-medium text-red-700">
                  {formError}
                </p>
              )}
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-line bg-white px-4 py-2 text-[13.5px] font-semibold text-ink hover:bg-muted cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                data-testid="template-save"
                className="rounded-lg bg-primary px-4 py-2 text-[13.5px] font-semibold text-white transition hover:bg-primary-hover disabled:opacity-60 cursor-pointer"
              >
                {saving ? "Saving…" : editing ? "Save changes" : "Save template"}
              </button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}
