import React, { useEffect, useState } from "react";
import {
  IconCheck,
  IconCode,
  IconCopy,
  IconEdit,
  IconFileText,
  IconRefresh,
  IconSparkles,
  IconX,
} from "@tabler/icons-react";
import { noteToMarkdown, renderMarkdown } from "../markdown";
import TemplatePicker from "./TemplatePicker";

function SectionCard({
  section,
  isStreamingSection,
  isAnyStreaming,
  onSaveSection,
  onRegenerateSection,
  onOpenTranscript,
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(section.markdown || "");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!editing) {
      setDraft(section.markdown || "");
    }
  }, [section.markdown, editing]);

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setSaveError("");
    try {
      await onSaveSection(section.key, draft);
      setEditing(false);
    } catch (error) {
      setSaveError(error.message || "Could not save this section.");
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async () => {
    if (!navigator.clipboard?.writeText) return;
    await navigator.clipboard.writeText(`## ${section.title}\n\n${section.markdown || ""}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const html = editing ? "" : renderMarkdown(section.markdown, isStreamingSection);

  return (
    <article
      data-section-key={section.key}
      className={`rounded-xl border bg-white transition ${
        isStreamingSection
          ? "border-sky ring-2 ring-sky-soft/50"
          : "border-line hover:border-[#d5dfef]"
      }`}
    >

      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <h3 className="truncate text-[13.5px] font-semibold tracking-[-0.01em] text-ink">
            {section.title}
          </h3>
          {isStreamingSection && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#eef4ff] px-2 py-0.5 text-[11px] font-medium text-primary">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" />
              Streaming
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          {!editing ? (
            <>
              <button
                type="button"
                onClick={handleCopy}
                disabled={isAnyStreaming}
                title="Copy section markdown"
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-slate-500 hover:bg-muted hover:text-ink disabled:opacity-40 cursor-pointer"
              >
                {copied ? (
                  <>
                    <IconCheck size={13} stroke={2.1} className="text-success" />
                    <span className="text-success">Copied</span>
                  </>
                ) : (
                  <IconCopy size={13} stroke={1.8} />
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setDraft(section.markdown || "");
                  setSaveError("");
                  setEditing(true);
                }}
                disabled={isAnyStreaming}
                title="Edit section Markdown"
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-slate-500 hover:bg-muted hover:text-ink disabled:opacity-40 cursor-pointer"
              >
                <IconEdit size={13} stroke={1.8} />
                <span>Edit</span>
              </button>

              <button
                type="button"
                onClick={() => onRegenerateSection(section.key)}
                disabled={isAnyStreaming}
                title="Regenerate this section"
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-slate-500 hover:bg-muted hover:text-primary disabled:opacity-40 cursor-pointer"
              >
                <IconRefresh
                  size={13}
                  stroke={1.9}
                  className={isStreamingSection ? "animate-spin text-primary" : ""}
                />
                <span className="hidden min-[420px]:inline">Regenerate</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setDraft(section.markdown || "");
                  setEditing(false);
                }}
                disabled={saving}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-slate-500 hover:bg-muted hover:text-ink cursor-pointer"
              >
                <IconX size={13} stroke={2} />
                <span>Cancel</span>
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={saving}
                className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-[12px] font-semibold text-white hover:bg-primary-hover disabled:opacity-60 cursor-pointer"
              >
                <IconCheck size={13} stroke={2.2} />
                <span>{saving ? "Saving..." : "Save"}</span>
              </button>
            </>
          )}
        </div>
      </div>

      <div className="px-4 py-3.5">
        {editing ? (
          <div>
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  handleSave();
                } else if (e.key === "Escape") {
                  setDraft(section.markdown || "");
                  setEditing(false);
                }
              }}
              rows={Math.max(4, Math.min(14, (draft.match(/\n/g)?.length || 0) + 3))}
              aria-label={`Edit ${section.title} markdown`}
              className="w-full rounded-lg border border-sky bg-paper px-3 py-2 font-mono text-[13px] leading-relaxed text-ink focus:outline-none focus:ring-2 focus:ring-sky-soft/70"
            />
            <p className="mt-1.5 text-[11.5px] text-slate-400">
              Markdown supported · Press <kbd className="rounded border border-line bg-muted px-1 py-0.5 font-mono text-[10.5px]">⌘/Ctrl + Enter</kbd> to save
            </p>
            {saveError && <p role="alert" className="mt-2 text-sm text-red-700">{saveError}</p>}
          </div>
        ) : html ? (
          <div
            className="os-markdown"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        ) : (
          <p className="text-[13.5px] italic text-slate-400">Not documented.</p>
        )}
      </div>
    </article>
  );
}

export default function NotePanel({
  visit,
  note,
  catalog,
  isStreaming,
  activeSectionKey,
  onSaveSection,
  onGenerateFull,
  onRegenerateSection,
  onOpenTranscript,
  templatesMap,
  selectedTemplate,
  onTemplateChange,
  onTemplateSaved,
  onTemplateDeleted,
}) {
  const [showJson, setShowJson] = useState(false);
  const [copiedAll, setCopiedAll] = useState(false);

  const sections = Array.isArray(note?.sections) ? note.sections : [];
  const templateKey = note?.template || "soap";
  const templateLabel =
    catalog?.templates?.[templateKey]?.label ||
    (templateKey.startsWith("custom:") ? "Deleted template" : templateKey.toUpperCase());
  const map = templatesMap || catalog?.templates || {};
  // The picked template differs from the one this note was written with.
  const templateChanged =
    sections.length > 0 && !isStreaming && selectedTemplate && selectedTemplate !== templateKey;

  const picker = (id) => (
    <TemplatePicker
      id={id}
      templatesMap={map}
      value={selectedTemplate || templateKey}
      disabled={isStreaming}
      onChange={onTemplateChange}
      onSaved={onTemplateSaved}
      onDeleted={onTemplateDeleted}
      inputClassName="py-1! text-[12.5px]!"
    />
  );

  const handleCopyAll = async () => {
    if (!navigator.clipboard?.writeText) return;
    await navigator.clipboard.writeText(noteToMarkdown(note));
    setCopiedAll(true);
    setTimeout(() => setCopiedAll(false), 1600);
  };

  return (
    <section aria-label="Clinical note" className="flex min-h-0 flex-1 flex-col">

      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="os-eyebrow text-slate-500">Clinical note</span>
          {sections.length > 0 && (
            <div className="w-48" data-testid="note-template-picker">
              {picker(`note-template-${visit?.id}`)}
            </div>
          )}
        </div>

        {sections.length > 0 && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowJson((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px] font-medium transition cursor-pointer ${
                showJson
                  ? "border-primary bg-[#eef4ff] text-primary"
                  : "border-line bg-white text-slate-600 hover:border-[#c7d9fc] hover:text-ink"
              }`}
            >
              <IconCode size={13} stroke={1.9} />
              <span>{showJson ? "Rendered" : "JSON"}</span>
            </button>
            <button
              type="button"
              onClick={handleCopyAll}
              disabled={isStreaming}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-white px-2.5 py-1 text-[12px] font-medium text-slate-600 transition hover:border-[#c7d9fc] hover:text-ink disabled:opacity-50 cursor-pointer"
            >
              {copiedAll ? (
                <>
                  <IconCheck size={13} stroke={2.1} className="text-success" />
                  <span className="text-success">Copied</span>
                </>
              ) : (
                <>
                  <IconCopy size={13} stroke={1.8} />
                  <span>Copy note</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>

      {templateChanged && (
        <div
          data-testid="template-regenerate-offer"
          className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#c7d9fc] bg-[#eef4ff] px-3.5 py-2.5 text-[13px] text-ink"
        >
          <span>
            This note was written with <strong className="font-semibold">{templateLabel}</strong>. Rewrite it with{" "}
            <strong className="font-semibold">{map[selectedTemplate]?.label || "the new template"}</strong>?
          </span>
          <span className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onTemplateChange?.(null)}
              className="rounded-lg px-2.5 py-1 text-[12.5px] font-medium text-slate-600 hover:bg-white cursor-pointer"
            >
              Keep current
            </button>
            <button
              type="button"
              data-testid="template-regenerate-btn"
              onClick={onGenerateFull}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1 text-[12.5px] font-semibold text-white hover:bg-primary-hover cursor-pointer"
            >
              <IconRefresh size={13} stroke={2.1} />
              Regenerate note
            </button>
          </span>
        </div>
      )}

      {sections.length === 0 && !isStreaming ? (
        <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-line bg-white/80 px-8 py-14 text-center">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-line bg-muted text-primary">
            <IconFileText size={21} stroke={1.7} />
          </div>
          <h3 className="mt-4 text-[16px] font-semibold tracking-[-0.015em] text-ink">
            No structured note yet
          </h3>
          <p className="mt-1.5 max-w-sm text-[13.5px] leading-relaxed text-slate-500">
            {visit?.transcript?.trim()
              ? "Your transcript is ready. Create the note to see each section as it is written."
              : "Record the visit or paste a transcript first."}
          </p>
          {!visit?.transcript?.trim() && onOpenTranscript && (
            <button
              type="button"
              onClick={onOpenTranscript}
              className="mt-5 inline-flex items-center gap-2 rounded-lg border border-line bg-white px-4 py-2 text-[13.5px] font-semibold text-ink transition hover:bg-muted cursor-pointer"
            >
              Open transcript
            </button>
          )}
          <div className="mt-5 w-full max-w-64 text-left" data-testid="empty-template-picker">
            <span className="mb-1 block text-[12px] font-medium text-slate-500">Template</span>
            {picker(`empty-template-${visit?.id}`)}
          </div>
          <button
            type="button"
            onClick={onGenerateFull}
            disabled={!visit?.transcript?.trim()}
            className="mt-3 inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-[13.5px] font-semibold text-white transition hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
          >
            <IconSparkles size={15} stroke={2} />
            <span>Create note</span>
          </button>
        </div>
      ) : showJson && !isStreaming ? (
        <div className="os-scroll flex-1 overflow-auto rounded-xl border border-line bg-deep p-4 text-[#e6edf7]">
          <pre className="font-mono text-[12.5px] leading-relaxed">
            {JSON.stringify(note, null, 2)}
          </pre>
        </div>
      ) : (
        <div className="os-scroll flex-1 space-y-3 pb-2 xl:overflow-y-auto xl:pr-0.5 xl:pb-6">
          {sections.map((section) => (
            <SectionCard
              key={section.key}
              section={section}
              isStreamingSection={isStreaming && activeSectionKey === section.key}
              isAnyStreaming={isStreaming}
              onSaveSection={onSaveSection}
              onRegenerateSection={onRegenerateSection}
            />
          ))}

          {isStreaming && sections.length === 0 && (
            <div className="rounded-xl border border-sky bg-white p-4">
              <div className="flex items-center gap-2 text-[13px] font-medium text-primary">
                <span className="h-2 w-2 animate-pulse rounded-full bg-primary" />
                <span>Connecting to model and streaming sections...</span>
                <span className="os-caret" />
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
