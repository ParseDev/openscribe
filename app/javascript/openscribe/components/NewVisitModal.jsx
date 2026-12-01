import React, { useEffect, useRef, useState } from "react";
import { IconX, IconPlus } from "@tabler/icons-react";

export default function NewVisitModal({ open, onClose, onCreate }) {
  const [patientName, setPatientName] = useState("");
  const [providerName, setProviderName] = useState("");
  const [specialty, setSpecialty] = useState("");
  const [transcript, setTranscript] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    setError("");
    setTimeout(() => inputRef.current?.focus(), 20);
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!patientName.trim()) {
      setError("Patient name is required.");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      await onCreate({
        patient_name: patientName.trim(),
        provider_name: providerName.trim() || null,
        specialty: specialty.trim() || null,
        transcript: transcript.trim() || null,
        status: "draft",
      });
      setPatientName("");
      setProviderName("");
      setSpecialty("");
      setTranscript("");
      onClose();
    } catch (err) {
      setError(err.message || "Could not create visit.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-deep/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-visit-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-2xl border border-line bg-paper shadow-xl">
        <div className="flex items-center justify-between border-b border-line px-6 py-4">
          <div>
            <span className="os-eyebrow text-[#a9631c]">New encounter</span>
            <h2
              id="new-visit-title"
              className="mt-1 text-lg font-bold tracking-[-0.02em] text-ink"
            >
              Create visit
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-muted hover:text-ink cursor-pointer"
          >
            <IconX size={18} stroke={1.9} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 px-6 py-5">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-[13px] text-red-700">
              {error}
            </div>
          )}

          <div>
            <label
              htmlFor="nv-patient"
              className="mb-1.5 block text-[13px] font-semibold text-ink"
            >
              Patient name <span className="text-red-500">*</span>
            </label>
            <input
              ref={inputRef}
              id="nv-patient"
              type="text"
              required
              value={patientName}
              onChange={(e) => setPatientName(e.target.value)}
              placeholder="e.g. Morgan Taylor"
              className="w-full rounded-lg border border-line bg-white px-3 py-2 text-[14px] text-ink placeholder:text-slate-400 focus:border-sky focus:outline-none focus:ring-2 focus:ring-sky-soft/70"
            />
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label
                htmlFor="nv-provider"
                className="mb-1.5 block text-[13px] font-semibold text-ink"
              >
                Clinician
              </label>
              <input
                id="nv-provider"
                type="text"
                value={providerName}
                onChange={(e) => setProviderName(e.target.value)}
                placeholder="e.g. Dr. Maya Chen"
                className="w-full rounded-lg border border-line bg-white px-3 py-2 text-[14px] text-ink placeholder:text-slate-400 focus:border-sky focus:outline-none focus:ring-2 focus:ring-sky-soft/70"
              />
            </div>

            <div>
              <label
                htmlFor="nv-specialty"
                className="mb-1.5 block text-[13px] font-semibold text-ink"
              >
                Specialty
              </label>
              <input
                id="nv-specialty"
                type="text"
                value={specialty}
                onChange={(e) => setSpecialty(e.target.value)}
                placeholder="e.g. Family Medicine"
                className="w-full rounded-lg border border-line bg-white px-3 py-2 text-[14px] text-ink placeholder:text-slate-400 focus:border-sky focus:outline-none focus:ring-2 focus:ring-sky-soft/70"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="nv-transcript"
              className="mb-1.5 block text-[13px] font-semibold text-ink"
            >
              Initial transcript <span className="font-normal text-slate-400">(optional)</span>
            </label>
            <textarea
              id="nv-transcript"
              rows={4}
              value={transcript}
              onChange={(e) => setTranscript(e.target.value)}
              placeholder="Paste visit transcript here, or record audio after creating the visit..."
              className="w-full rounded-lg border border-line bg-white px-3 py-2 font-mono text-[12.5px] leading-relaxed text-ink placeholder:font-sans placeholder:text-slate-400 focus:border-sky focus:outline-none focus:ring-2 focus:ring-sky-soft/70"
            />
          </div>

          <div className="flex items-center justify-end gap-2.5 border-t border-line pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-line bg-white px-4 py-2 text-[13.5px] font-medium text-ink hover:bg-muted cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-[13.5px] font-semibold text-white transition hover:bg-primary-hover disabled:opacity-60 cursor-pointer"
            >
              <IconPlus size={15} stroke={2.2} />
              <span>{submitting ? "Creating..." : "Create visit"}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
