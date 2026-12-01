import React, { useEffect, useState } from "react";
import {
  IconCheck,
  IconAlertCircle,
  IconChevronDown,
  IconEye,
  IconEyeOff,
  IconLock,
  IconPlugConnected,
  IconTrash,
  IconX,
} from "@tabler/icons-react";
import { testSettings, updateSettings } from "../api";

export default function SettingsModal({
  open,
  onClose,
  settings,
  catalog,
  onSaved,
}) {
  const [provider, setProvider] = useState("openai");
  const [model, setModel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [template, setTemplate] = useState("soap");
  const [transcriptionModel, setTranscriptionModel] = useState("whisper-1");

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState(null); // { type: 'ok' | 'error', text }

  useEffect(() => {
    if (!open || !settings) return;
    const prov = settings.provider || "openai";
    const provMeta = catalog?.providers?.[prov];
    setProvider(prov);
    setModel(settings.model || provMeta?.default || "");
    setBaseUrl(settings.base_url || "");
    setApiKey("");
    setShowKey(false);
    setTemplate(settings.template || "soap");
    setTranscriptionModel(settings.transcription_model || "whisper-1");
    setFeedback(null);
  }, [open, settings, catalog]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const providersMap = catalog?.providers || {};
  const templatesMap = catalog?.templates || {};
  const currentProv = providersMap[provider] || {};
  const presetModels = currentProv.models || [];
  const allowsCustomModel = Boolean(currentProv.custom_model);
  const needsBaseUrl = provider === "openai_compatible";
  const needsKey = currentProv.needs_key !== false;
  const transcriptionModels = currentProv.transcription || [];

  const handleProviderChange = (nextProvider) => {
    setProvider(nextProvider);
    const meta = providersMap[nextProvider] || {};
    setModel(meta.default || "");
    setFeedback(null);
  };

  const buildPayload = () => {
    const payload = {
      provider,
      model: model.trim(),
      template,
      transcription_model: transcriptionModel,
    };
    if (needsBaseUrl) {
      payload.base_url = baseUrl.trim();
    }
    if (apiKey.trim()) {
      payload.api_key = apiKey.trim();
    }
    return payload;
  };

  const handleSave = async (e) => {
    e?.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const updated = await updateSettings(buildPayload());
      setApiKey("");
      onSaved?.(updated);
      setFeedback({ type: "ok", text: "Settings saved to local SQLite." });
    } catch (err) {
      setFeedback({ type: "error", text: err.message || "Could not save settings." });
    } finally {
      setSaving(false);
    }
  };

  const handleClearKey = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const updated = await updateSettings({ api_key: "clear" });
      setApiKey("");
      onSaved?.(updated);
      setFeedback({ type: "ok", text: "Stored API key removed." });
    } catch (err) {
      setFeedback({ type: "error", text: err.message || "Could not clear key." });
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setFeedback(null);
    try {
      const updated = await updateSettings(buildPayload());
      setApiKey("");
      onSaved?.(updated);
      await testSettings();
      setFeedback({
        type: "ok",
        text: `Connection succeeded (${provider}${updated.model ? ` · ${updated.model}` : ""}).`,
      });
    } catch (err) {
      setFeedback({
        type: "error",
        text: err.message || "Connection test failed.",
      });
    } finally {
      setTesting(false);
    }
  };

  const isPresetModel = presetModels.includes(model);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-deep/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-xl flex-col rounded-2xl border border-line bg-paper shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line px-6 py-4">
          <div>
            <span className="os-eyebrow text-[#a9631c]">Configuration</span>
            <h2
              id="settings-modal-title"
              className="mt-1 text-lg font-bold tracking-[-0.02em] text-ink"
            >
              LLM &amp; Note Settings
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-muted hover:text-ink cursor-pointer"
          >
            <IconX size={18} stroke={1.9} />
          </button>
        </div>

        {/* Form body */}
        <form
          onSubmit={handleSave}
          className="os-scroll flex-1 space-y-4 overflow-y-auto px-6 py-5"
        >
          {/* Provider */}
          <div>
            <label
              htmlFor="set-provider"
              className="mb-1.5 block text-[13px] font-semibold text-ink"
            >
              Provider
            </label>
            <div className="relative">
              <select
                id="set-provider"
                value={provider}
                onChange={(e) => handleProviderChange(e.target.value)}
                className="w-full appearance-none rounded-lg border border-line bg-white py-2 pr-9 pl-3 text-[14px] text-ink focus:border-sky focus:outline-none focus:ring-2 focus:ring-sky-soft/70 cursor-pointer"
              >
                {Object.entries(providersMap).map(([key, meta]) => (
                  <option key={key} value={key}>
                    {meta.label}
                  </option>
                ))}
              </select>
              <IconChevronDown
                size={15}
                stroke={1.9}
                className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-slate-400"
              />
            </div>
          </div>

          {/* Model */}
          <div>
            <label
              htmlFor="set-model"
              className="mb-1.5 block text-[13px] font-semibold text-ink"
            >
              Model
            </label>

            {presetModels.length > 0 && (
              <div className="relative">
                <select
                  id="set-model"
                  value={isPresetModel ? model : "__custom__"}
                  onChange={(e) => {
                    if (e.target.value === "__custom__") {
                      setModel("");
                    } else {
                      setModel(e.target.value);
                    }
                  }}
                  className="w-full appearance-none rounded-lg border border-line bg-white py-2 pr-9 pl-3 text-[14px] text-ink focus:border-sky focus:outline-none focus:ring-2 focus:ring-sky-soft/70 cursor-pointer"
                >
                  {presetModels.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                  {allowsCustomModel && (
                    <option value="__custom__">Custom model ID...</option>
                  )}
                </select>
                <IconChevronDown
                  size={15}
                  stroke={1.9}
                  className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-slate-400"
                />
              </div>
            )}

            {(allowsCustomModel && (!isPresetModel || presetModels.length === 0)) && (
              <input
                id={presetModels.length === 0 ? "set-model" : "set-model-custom"}
                type="text"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={
                  provider === "ollama"
                    ? "e.g. llama3.1 or qwen2.5:14b"
                    : "e.g. llama-3.3-70b-versatile or deepseek-chat"
                }
                className={`${
                  presetModels.length > 0 ? "mt-2" : ""
                } w-full rounded-lg border border-line bg-white px-3 py-2 font-mono text-[13px] text-ink placeholder:font-sans placeholder:text-slate-400 focus:border-sky focus:outline-none focus:ring-2 focus:ring-sky-soft/70`}
              />
            )}
          </div>

          {/* Base URL (only for openai_compatible) */}
          {needsBaseUrl && (
            <div>
              <label
                htmlFor="set-base-url"
                className="mb-1.5 block text-[13px] font-semibold text-ink"
              >
                Base URL
              </label>
              <input
                id="set-base-url"
                type="url"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.groq.com/openai/v1"
                className="w-full rounded-lg border border-line bg-white px-3 py-2 font-mono text-[13px] text-ink placeholder:font-sans placeholder:text-slate-400 focus:border-sky focus:outline-none focus:ring-2 focus:ring-sky-soft/70"
              />
              <p className="mt-1 text-[12px] text-slate-500">
                Any OpenAI-compatible root URL (Groq, OpenRouter, DeepSeek, vLLM).
              </p>
            </div>
          )}

          {/* API Key */}
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label
                htmlFor="set-api-key"
                className="text-[13px] font-semibold text-ink"
              >
                API Key
              </label>
              {needsKey && settings?.api_key_set && (
                <button
                  type="button"
                  onClick={handleClearKey}
                  disabled={saving}
                  className="inline-flex items-center gap-1 text-[12px] font-medium text-slate-500 hover:text-red-600 cursor-pointer"
                >
                  <IconTrash size={13} stroke={1.9} />
                  <span>Clear stored key</span>
                </button>
              )}
            </div>

            {needsKey ? (
              <>
                <div className="relative">
                  <input
                    id="set-api-key"
                    type={showKey ? "text" : "password"}
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    autoComplete="off"
                    placeholder={
                      settings?.api_key_set
                        ? `Key saved (${settings.api_key_hint || "••••"}) — leave blank to keep`
                        : "Paste your provider API key"
                    }
                    className="w-full rounded-lg border border-line bg-white py-2 pr-10 pl-3 font-mono text-[13px] text-ink placeholder:font-sans placeholder:text-slate-400 focus:border-sky focus:outline-none focus:ring-2 focus:ring-sky-soft/70"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    aria-label={showKey ? "Hide API key" : "Show API key"}
                    className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-1 text-slate-400 hover:bg-muted hover:text-ink cursor-pointer"
                  >
                    {showKey ? <IconEyeOff size={16} stroke={1.8} /> : <IconEye size={16} stroke={1.8} />}
                  </button>
                </div>
                <p className="mt-1.5 flex items-start gap-1.5 text-[12px] leading-snug text-slate-500">
                  <IconLock size={13} stroke={1.9} className="mt-0.5 shrink-0 text-success" />
                  <span>
                    Stored locally in this SQLite file, never leaves your machine except to the provider you chose.
                  </span>
                </p>
              </>
            ) : (
              <div className="rounded-lg border border-line bg-muted/70 px-3.5 py-2.5 text-[13px] text-slate-600">
                No API key required for local Ollama (<code className="font-mono text-[12px]">http://localhost:11434</code>).
              </div>
            )}
          </div>

          {/* Template & Transcription */}
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label
                htmlFor="set-template"
                className="mb-1.5 block text-[13px] font-semibold text-ink"
              >
                Default note template
              </label>
              <div className="relative">
                <select
                  id="set-template"
                  value={template}
                  onChange={(e) => setTemplate(e.target.value)}
                  className="w-full appearance-none rounded-lg border border-line bg-white py-2 pr-9 pl-3 text-[14px] text-ink focus:border-sky focus:outline-none focus:ring-2 focus:ring-sky-soft/70 cursor-pointer"
                >
                  {Object.entries(templatesMap).map(([key, meta]) => (
                    <option key={key} value={key}>
                      {meta.label}
                    </option>
                  ))}
                </select>
                <IconChevronDown
                  size={15}
                  stroke={1.9}
                  className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-slate-400"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="set-transcription"
                className="mb-1.5 block text-[13px] font-semibold text-ink"
              >
                Transcription model
              </label>
              {transcriptionModels.length > 0 ? (
                <div className="relative">
                  <select
                    id="set-transcription"
                    value={transcriptionModel}
                    onChange={(e) => setTranscriptionModel(e.target.value)}
                    className="w-full appearance-none rounded-lg border border-line bg-white py-2 pr-9 pl-3 text-[14px] text-ink focus:border-sky focus:outline-none focus:ring-2 focus:ring-sky-soft/70 cursor-pointer"
                  >
                    {transcriptionModels.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                  <IconChevronDown
                    size={15}
                    stroke={1.9}
                    className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-slate-400"
                  />
                </div>
              ) : (
                <div className="rounded-lg border border-line bg-muted/60 px-3 py-2 text-[12.5px] text-slate-500">
                  Paste transcript (audio uses OpenAI format)
                </div>
              )}
            </div>
          </div>

          {/* Feedback banner */}
          {feedback && (
            <div
              className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-[13px] ${
                feedback.type === "ok"
                  ? "border-[#c4e4d3] bg-[#edf7f2] text-success"
                  : "border-red-200 bg-red-50 text-red-700"
              }`}
            >
              {feedback.type === "ok" ? (
                <IconCheck size={16} stroke={2.1} className="mt-0.5 shrink-0" />
              ) : (
                <IconAlertCircle size={16} stroke={2} className="mt-0.5 shrink-0" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          {/* Footer actions */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-line pt-4">
            <button
              type="button"
              onClick={handleTest}
              disabled={testing || saving}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-white px-3.5 py-2 text-[13.5px] font-medium text-ink transition hover:border-[#c7d9fc] hover:bg-[#f7faff] disabled:opacity-60 cursor-pointer"
            >
              <IconPlugConnected size={16} stroke={1.9} />
              <span>{testing ? "Testing..." : "Test connection"}</span>
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-line bg-white px-4 py-2 text-[13.5px] font-medium text-ink hover:bg-muted cursor-pointer"
              >
                Close
              </button>
              <button
                type="submit"
                disabled={saving || testing}
                className="rounded-lg bg-primary px-4 py-2 text-[13.5px] font-semibold text-white transition hover:bg-primary-hover disabled:opacity-60 cursor-pointer"
              >
                {saving ? "Saving..." : "Save settings"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
