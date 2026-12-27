import { useEffect } from 'react';

// Global reference counter & saved scroll positions for modal scroll locks
let activeLocksCount = 0;
let savedScrollY = 0;
let savedScrollX = 0;
let savedMainScrollTop = 0;

/**
 * Custom hook to lock scrolling when a modal or mobile drawer is open.
 * Preserves scroll position across html, body, and #main-content, preventing
 * background scroll-chaining on iOS Safari, Android Chrome, and desktop.
 * Also sets data-modal-open="true" to disable PullToRefresh while open.
 * Uses reference counting so nested modals never prematurely release the lock.
 *
 * @param {boolean} isOpen - Whether the modal/drawer is currently open
 */
export const useScrollLock = (isOpen) => {
  useEffect(() => {
    if (!isOpen) return;

    const html = document.documentElement;
    const body = document.body;
    const mainContent = document.getElementById('main-content');

    // First active lock: capture scroll positions and lock html, body & #main-content
    if (activeLocksCount === 0) {
      savedScrollY = window.scrollY || window.pageYOffset || 0;
      savedScrollX = window.scrollX || window.pageXOffset || 0;

      body.setAttribute('data-modal-open', 'true');
      html.style.overflow = 'hidden';
      html.style.overscrollBehavior = 'none';

      body.style.position = 'fixed';
      body.style.top = `-${savedScrollY}px`;
      body.style.left = `-${savedScrollX}px`;
      body.style.right = '0';
      body.style.width = '100%';
      body.style.overflow = 'hidden';
      body.style.overscrollBehavior = 'none';

      if (mainContent) {
        savedMainScrollTop = mainContent.scrollTop;
        mainContent.style.overflow = 'hidden';
        mainContent.style.overscrollBehavior = 'none';
      }
    }

    activeLocksCount++;

    return () => {
      activeLocksCount = Math.max(0, activeLocksCount - 1);

      // When all locks have been released, unlock and restore exact scroll positions
      if (activeLocksCount === 0) {
        body.removeAttribute('data-modal-open');
        html.style.overflow = '';
        html.style.overscrollBehavior = '';

        body.style.position = '';
        body.style.top = '';
        body.style.left = '';
        body.style.right = '';
        body.style.width = '';
        body.style.overflow = '';
        body.style.overscrollBehavior = '';

        if (mainContent) {
          mainContent.style.overflow = '';
          mainContent.style.overscrollBehavior = '';
          mainContent.scrollTop = savedMainScrollTop;
        }

        if (savedScrollX || savedScrollY) {
          window.scrollTo(savedScrollX, savedScrollY);
        }
      }
    };
  }, [isOpen]);
};

export default useScrollLock;
