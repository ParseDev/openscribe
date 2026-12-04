import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { IconCheck, IconChevronDown, IconPlus } from "@tabler/icons-react";

// Type-ahead select. Options are strings or { value, label, hint }.
//
// - Typing filters (accent and case insensitive, prefix matches first).
// - Arrow keys move, Enter picks, Escape reverts, Tab/blur commits.
// - allowCustom: free text is accepted as the value ("Use “…”").
// - onCreate(query): adds a "Create “…”" row (e.g. a new patient).
// - loadOptions(query, signal): async options instead of a static list.
// - inline: the list renders in the flow (inside a popover) instead of
//   floating under the input.
// - footerAction { label, onSelect }: a row pinned under the options (e.g.
//   "Create new template"), reachable with the arrow keys like any row.
// - renderOptionActions(option): small buttons at the end of a row. They
//   keep the list open; their clicks never pick the row.

const normalize = (text) =>
  String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();

function toOption(option) {
  if (option && typeof option === "object") {
    return { value: option.value, label: option.label ?? String(option.value), hint: option.hint, data: option };
  }
  return { value: option, label: String(option) };
}

// Rank 0: label starts with the query, 1: a word starts with it, 2: contains
// it, 3: every query word appears somewhere. null: no match.
function rank(label, query) {
  const text = normalize(label);
  if (text.startsWith(query)) return 0;
  if (text.split(/[\s/&(),-]+/).some((word) => word.startsWith(query))) return 1;
  if (text.includes(query)) return 2;
  const words = query.split(/\s+/).filter(Boolean);
  if (words.length > 1 && words.every((word) => text.includes(word))) return 3;
  return null;
}

export function filterOptions(options, query) {
  const q = normalize(query);
  if (!q) return options;
  return options
    .map((option, index) => ({ option, index, score: rank(option.label, q) }))
    .filter((entry) => entry.score !== null)
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map((entry) => entry.option);
}

function Highlight({ label, query }) {
  const q = normalize(query);
  if (!q) return label;
  const at = normalize(label).indexOf(q);
  // normalize() can shift indices for decomposed characters; only highlight
  // when lengths line up.
  if (at < 0 || normalize(label).length !== label.length) return label;
  return (
    <>
      {label.slice(0, at)}
      <mark className="bg-transparent font-semibold text-ink">{label.slice(at, at + q.length)}</mark>
      {label.slice(at + q.length)}
    </>
  );
}

export default function Combobox({
  id,
  value,
  onChange,
  options = [],
  loadOptions,
  onCreate,
  createLabel = (query) => `Create “${query}”`,
  allowCustom = false,
  placeholder,
  ariaLabel,
  autoFocus = false,
  inline = false,
  disabled = false,
  maxResults = 80,
  emptyMessage = "No matches",
  inputClassName = "",
  icon = null,
  chevron = true,
  onClose,
  footerAction = null,
  renderOptionActions,
}) {
  const listId = useId();
  const inputRef = useRef(null);
  const listRef = useRef(null);
  // Set when a pick already happened, so the blur that follows doesn't
  // commit the stale typed text a second time.
  const pickedRef = useRef(false);
  const [open, setOpen] = useState(inline);
  const [query, setQuery] = useState("");
  const [dirty, setDirty] = useState(false);
  const [active, setActive] = useState(0);
  const [remote, setRemote] = useState(null);
  const [loading, setLoading] = useState(false);

  const staticOptions = useMemo(() => options.map(toOption), [options]);
  const selected = staticOptions.find((o) => o.value === value);
  const displayValue = selected?.label ?? (value || "");

  // Async options, debounced.
  useEffect(() => {
    if (!loadOptions || !open) return;
    const controller = new AbortController();
    setLoading(true);
    const timer = setTimeout(() => {
      loadOptions(dirty ? query.trim() : "", controller.signal)
        .then((list) => {
          if (!controller.signal.aborted) setRemote(list.map(toOption));
        })
        .catch((error) => {
          if (error.name !== "AbortError") setRemote([]);
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, dirty ? 150 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [loadOptions, open, query, dirty]);

  const trimmed = query.trim();
  const matches = useMemo(() => {
    // Results can lag the typed text; filter them locally too so a quick
    // Enter never picks a row from an older query.
    if (loadOptions) return filterOptions(remote || [], dirty ? trimmed : "");
    return filterOptions(staticOptions, dirty ? trimmed : "").slice(0, maxResults);
  }, [loadOptions, remote, staticOptions, dirty, trimmed, maxResults]);

  const exact = matches.some((o) => normalize(o.label) === normalize(trimmed));
  const items = [...matches.map((option) => ({ kind: "option", option }))];
  if (dirty && trimmed && !exact) {
    if (onCreate) items.push({ kind: "create", label: createLabel(trimmed) });
    else if (allowCustom) items.push({ kind: "custom", label: `Use “${trimmed}”` });
  }
  const hasRows = items.length > 0;
  if (footerAction) items.push({ kind: "footer", label: footerAction.label });

  // Keep the highlighted row valid and visible.
  useEffect(() => {
    if (!open) return;
    if (!dirty) {
      const current = items.findIndex((item) => item.kind === "option" && item.option.value === value);
      setActive(current >= 0 ? current : 0);
    } else {
      setActive(0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, trimmed, dirty, remote]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const close = () => {
    setDirty(false);
    setQuery("");
    if (!inline) setOpen(false);
    onClose?.();
  };

  const choose = (item) => {
    if (!item) return;
    if (item.kind === "option") onChange?.(item.option.value, item.option.data ?? item.option);
    else if (item.kind === "create") onCreate(trimmed);
    else if (item.kind === "custom") onChange?.(trimmed, null);
    close();
    if (item.kind === "footer") {
      if (!inline) {
        pickedRef.current = true;
        inputRef.current?.blur();
        pickedRef.current = false;
      }
      footerAction.onSelect();
      return;
    }
    if (!inline) {
      pickedRef.current = true;
      inputRef.current?.blur();
      pickedRef.current = false;
    }
  };

  // Leaving the field: free text is kept when custom values are allowed.
  const commitOnLeave = () => {
    if (!dirty) return close();
    if (!trimmed && allowCustom) {
      onChange?.("", null);
      return close();
    }
    const match = matches.find((o) => normalize(o.label) === normalize(trimmed));
    if (match) return choose({ kind: "option", option: match });
    if (allowCustom && trimmed) return choose({ kind: "custom" });
    close();
  };

  const onKeyDown = (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open) setOpen(true);
      else setActive((i) => Math.min(i + 1, items.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (event.key === "Home" && open && !dirty) {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End" && open && !dirty) {
      event.preventDefault();
      setActive(items.length - 1);
    } else if (event.key === "Enter") {
      if (!open) return;
      event.preventDefault();
      if (items[active]) choose(items[active]);
      else commitOnLeave();
    } else if (event.key === "Escape") {
      if (open || dirty) {
        event.preventDefault();
        event.stopPropagation();
        setDirty(false);
        setQuery("");
        if (inline) onClose?.();
        else setOpen(false);
      }
    } else if (event.key === "Tab") {
      if (open) commitOnLeave();
    }
  };

  const showList = open && !disabled;
  const list = showList && (
    <ul
      ref={listRef}
      id={listId}
      role="listbox"
      aria-label={ariaLabel}
      className={`os-scroll overflow-y-auto py-1 text-[13.5px] ${
        inline
          ? "max-h-72"
          : "absolute top-full left-0 z-50 mt-1 max-h-72 w-full min-w-[220px] rounded-lg border border-line bg-white shadow-lg"
      }`}
      onMouseDown={(event) => event.preventDefault()}
    >
      {items.map((item, index) => {
        const isActive = index === active;
        const isSelected = item.kind === "option" && item.option.value === value && value !== "" && value != null;
        const row = (
          <li
            key={item.kind === "option" ? `o-${item.option.value}` : item.kind}
            id={`${listId}-${index}`}
            data-index={index}
            role="option"
            aria-selected={isActive}
            onMouseMove={() => setActive(index)}
            onClick={() => choose(item)}
            className={`mx-1 flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 ${
              isActive ? "bg-[#eef3ff] text-ink" : "text-slate-700"
            } ${item.kind !== "option" ? "font-medium text-primary" : ""}`}
          >
            {item.kind === "option" ? (
              <>
                <span className="min-w-0 flex-1 truncate">
                  <Highlight label={item.option.label} query={dirty ? trimmed : ""} />
                </span>
                {item.option.hint && (
                  // Rows with actions give the label the room on phones.
                  <span
                    className={`shrink-0 text-[11.5px] text-slate-400 ${renderOptionActions ? "max-sm:hidden" : ""}`}
                  >
                    {item.option.hint}
                  </span>
                )}
                {isSelected && <IconCheck size={14} stroke={2.2} className="shrink-0 text-primary" />}
                {renderOptionActions && (
                  <span
                    className="flex shrink-0 items-center gap-0.5"
                    onClick={(event) => event.stopPropagation()}
                  >
                    {renderOptionActions(item.option.data ?? item.option, { active: isActive })}
                  </span>
                )}
              </>
            ) : (
              <>
                <IconPlus size={14} stroke={2.2} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
              </>
            )}
          </li>
        );
        if (item.kind !== "footer") return row;
        return (
          <React.Fragment key="footer">
            {!hasRows && (
              <li role="presentation" className="px-3.5 py-2 text-[12.5px] text-slate-400">
                {loading ? "Searching…" : emptyMessage}
              </li>
            )}
            <li role="presentation" className="mx-2 my-1 border-t border-line" />
            {row}
          </React.Fragment>
        );
      })}
      {items.length === 0 && (
        <li className="px-3.5 py-2 text-[12.5px] text-slate-400">{loading ? "Searching…" : emptyMessage}</li>
      )}
    </ul>
  );

  return (
    <div className="relative">
      <div className="relative">
        {icon && (
          <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-slate-400">{icon}</span>
        )}
        <input
          ref={inputRef}
          id={id}
          type="text"
          role="combobox"
          autoComplete="off"
          spellCheck={false}
          autoFocus={autoFocus}
          disabled={disabled}
          aria-label={ariaLabel}
          aria-expanded={Boolean(showList)}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showList && items[active] ? `${listId}-${active}` : undefined}
          value={dirty || inline ? query : displayValue}
          placeholder={inline ? placeholder : displayValue || placeholder}
          onChange={(event) => {
            setQuery(event.target.value);
            setDirty(true);
            setOpen(true);
          }}
          onFocus={(event) => {
            setOpen(true);
            event.target.select();
          }}
          onClick={() => setOpen(true)}
          onBlur={() => {
            if (!inline && !pickedRef.current) commitOnLeave();
          }}
          onKeyDown={onKeyDown}
          className={`w-full rounded-lg border border-line bg-white py-2 pr-8 ${icon ? "pl-9" : "pl-3"} text-[14px] text-ink placeholder:text-slate-400 focus:border-sky focus:outline-none focus:ring-2 focus:ring-sky-soft/70 disabled:opacity-60 ${inputClassName}`}
        />
        {!inline && chevron && (
          <IconChevronDown
            size={15}
            stroke={1.9}
            className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-slate-400"
          />
        )}
      </div>
      {list}
    </div>
  );
}
