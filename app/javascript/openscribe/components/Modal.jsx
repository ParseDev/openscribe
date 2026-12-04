import React, { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

export default function Modal({ titleId, onClose, children }) {
  const ref = useRef(null);

  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  // Portaled so a modal opened from inside a form (Settings) is not a nested
  // <form> in the DOM.
  return createPortal(
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className="fixed inset-0 m-auto h-full max-h-none w-full max-w-none items-center justify-center bg-transparent p-4 open:flex backdrop:bg-deep/45"
      onCancel={(event) => {
        // React bubbles "cancel" through the component tree, so a dialog
        // opened from inside another (a template editor over Settings) must
        // not close its parent too.
        event.stopPropagation();
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {children}
    </dialog>,
    document.body
  );
}
