import React from "react";

export default function HostedNotice() {
  return (
    <div
      role="note"
      className="flex shrink-0 items-center justify-center gap-2 border-b border-[#f4d7b6] bg-[#fef5ea] px-4 py-1.5 text-center text-[12.5px] text-[#7a4510]"
    >
      <span>Hosted preview. Don't enter real patient information.</span>
      <a href="/#self-host" className="font-semibold text-[#7a4510] underline underline-offset-2 hover:text-ink">
        Self-host OpenScribe
      </a>
    </div>
  );
}
