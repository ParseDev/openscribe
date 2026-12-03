import React, { useEffect, useRef, useState } from "react";
import { IconChevronDown, IconExternalLink, IconLogout, IconUserCircle } from "@tabler/icons-react";
import { accountLinks, logout } from "../api";

const EXTRA_LINKS = accountLinks();

export default function AccountMenu({ email }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!email) return null;

  const handleLogout = async () => {
    setBusy(true);
    await logout();
  };

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Account"
        title={email}
        className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-white px-2.5 py-1.5 text-[12.5px] font-medium text-ink transition hover:border-[#c7d9fc] hover:bg-[#f7faff] cursor-pointer"
      >
        <IconUserCircle size={16} stroke={1.8} className="text-slate-600" />
        <span className="hidden max-w-[180px] truncate lg:inline">{email}</span>
        <IconChevronDown size={14} stroke={1.8} className="text-slate-500" />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 z-30 mt-1.5 w-60 overflow-hidden rounded-xl border border-line bg-white py-1 shadow-lg"
        >
          <div className="border-b border-line px-3.5 py-2.5">
            <p className="text-[11.5px] text-slate-500">Signed in as</p>
            <p className="truncate text-[13px] font-medium text-ink">{email}</p>
          </div>
          {EXTRA_LINKS.map((link) => (
            <a
              key={link.href}
              role="menuitem"
              href={link.href}
              className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-[13px] text-ink hover:bg-[#f7faff]"
            >
              <IconExternalLink size={15} stroke={1.8} className="text-slate-600" />
              <span>{link.label}</span>
            </a>
          ))}
          <button
            type="button"
            role="menuitem"
            onClick={handleLogout}
            disabled={busy}
            className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-[13px] text-ink hover:bg-[#f7faff] disabled:opacity-60 cursor-pointer"
          >
            <IconLogout size={15} stroke={1.8} className="text-slate-600" />
            <span>{busy ? "Logging out" : "Log out"}</span>
          </button>
        </div>
      )}
    </div>
  );
}
