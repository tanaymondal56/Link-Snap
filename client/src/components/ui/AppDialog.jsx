import { useEffect, useRef } from 'react';
import useScrollLock from '../../hooks/useScrollLock';

const SUPPORTS_CLOSEDBY =
  typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;

const EXIT_DURATION_MS = 180;

const isPointOutsideDialog = (dialog, clientX, clientY) => {
  const rect = dialog.getBoundingClientRect();
  return (
    clientX < rect.left ||
    clientX > rect.right ||
    clientY < rect.top ||
    clientY > rect.bottom
  );
};

/**
 * Reusable native top-layer <dialog> modal wrapper.
 * - Uses showModal() for native focus trapping, inert background, and top-layer stacking.
 * - Uses native closedby="any" / "closerequest" with a Safari pointerdown+pointerup
 *   getBoundingClientRect() fallback when closedBy is unsupported.
 * - Plays the .closing exit transition before calling close(), with timer cleanup on reopen/unmount.
 */
const AppDialog = ({
  isOpen,
  onClose,
  titleId,
  ariaLabel,
  maxWidthClass = 'max-w-lg',
  closeOnBackdrop = true,
  className = '',
  children,
}) => {
  const dialogRef = useRef(null);
  const closeTimerRef = useRef(null);
  const pointerDownOutsideRef = useRef(false);
  const isOpenRef = useRef(isOpen);
  const onCloseRef = useRef(onClose);

  // Reference-counted background scroll lock (prevents mobile iOS/Android scroll-chaining)
  useScrollLock(isOpen);

  useEffect(() => {
    isOpenRef.current = isOpen;
    onCloseRef.current = onClose;
  }, [isOpen, onClose]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;

    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }

    if (isOpen) {
      dlg.classList.remove('closing');
      if (!dlg.open) {
        try {
          dlg.showModal();
        } catch {
          // Ignore InvalidStateError (e.g., StrictMode double-invoke or detached node)
        }
      }
    } else if (dlg.open) {
      dlg.classList.add('closing');
      closeTimerRef.current = setTimeout(() => {
        closeTimerRef.current = null;
        dlg.classList.remove('closing');
        try {
          if (dlg.open) {
            dlg.close();
          }
        } catch {
          // Ignore if already closed or unmounted
        }
      }, EXIT_DURATION_MS);
    }

    return () => {
      if (closeTimerRef.current !== null) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, [isOpen]);

  const handleCancel = (e) => {
    // Ignore bubbled cancel events from nested <AppDialog> instances
    if (e.target !== dialogRef.current) return;
    // Route Escape & native closedby light-dismiss through React state so exit animation runs cleanly
    e.preventDefault();
    e.stopPropagation();
    onCloseRef.current?.();
  };

  const handleNativeClose = (e) => {
    // React 19 propagates <dialog onClose> up the React tree — ignore nested dialog closes
    if (e.target !== dialogRef.current) return;
    e.stopPropagation();
    // Sync back to React if closed externally without going through React state
    if (isOpenRef.current) {
      onCloseRef.current?.();
    }
  };

  const handlePointerDown = (e) => {
    if (SUPPORTS_CLOSEDBY || !closeOnBackdrop) return;
    const dlg = dialogRef.current;
    if (!dlg || e.target !== dlg) {
      pointerDownOutsideRef.current = false;
      return;
    }
    pointerDownOutsideRef.current = isPointOutsideDialog(dlg, e.clientX, e.clientY);
  };

  const handlePointerUp = (e) => {
    if (SUPPORTS_CLOSEDBY || !closeOnBackdrop) return;
    const wasDownOutside = pointerDownOutsideRef.current;
    pointerDownOutsideRef.current = false;
    if (!wasDownOutside) return;

    const dlg = dialogRef.current;
    if (!dlg || e.target !== dlg) return;
    if (isPointOutsideDialog(dlg, e.clientX, e.clientY)) {
      onCloseRef.current?.();
    }
  };

  const handlePointerCancel = () => {
    pointerDownOutsideRef.current = false;
  };

  return (
    <dialog
      ref={dialogRef}
      closedby={closeOnBackdrop ? 'any' : 'closerequest'}
      aria-labelledby={titleId || undefined}
      aria-label={!titleId && ariaLabel ? ariaLabel : undefined}
      onCancel={handleCancel}
      onClose={handleNativeClose}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      className={`app-dialog m-auto w-[calc(100%-2rem)] ${maxWidthClass} ${className}`.trim()}
    >
      {children}
    </dialog>
  );
};

export default AppDialog;
