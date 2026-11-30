import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { X } from 'lucide-react';

export default function Dialog({ open, viewKey, drawer, titleId, onClose, children }) {
  const ref = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const dialog = ref.current;
    if (!open) return;
    const previous = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.showModal();
    return () => {
      dialog.close();
      document.body.style.overflow = overflow;
      if (previous?.isConnected) previous.focus();
    };
  }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => ref.current?.querySelector('[data-autofocus]')?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open, viewKey]);
  return <dialog ref={ref} className={`dialog ${drawer ? 'dialog-drawer' : 'dialog-detail'}`} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); closeRef.current(); }}
    onClick={event => {
      if (event.target !== ref.current) return;
      const r = ref.current.getBoundingClientRect();
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) closeRef.current();
    }}>
    <button className="icon-button dialog-close" aria-label="Cerrar panel" onClick={onClose}><X size={21} /></button>
    {children}
  </dialog>;
}
