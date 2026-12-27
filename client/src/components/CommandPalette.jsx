import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router';
import {
  Search,
  LayoutDashboard,
  Link as LinkIcon,
  UserCircle,
  Settings,
  Crown,
  Sparkles,
  Rocket,
  Plus,
  Shield,
  CornerDownLeft,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import useScrollLock from '../hooks/useScrollLock';

const isTypingTarget = (target) => {
  if (!target || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable || target.closest('[contenteditable="true"]')) return true;
  return false;
};

const isPointOutsideRect = (e, rect) =>
  e.clientX < rect.left ||
  e.clientX > rect.right ||
  e.clientY < rect.top ||
  e.clientY > rect.bottom;

export default function CommandPalette() {
  const { user, isAdmin } = useAuth();
  const navigate = useNavigate();

  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const dialogRef = useRef(null);
  const inputRef = useRef(null);
  const closeTimerRef = useRef(null);
  const closeListenerRef = useRef(null);
  const pointerDownOutsideRef = useRef(false);

  useScrollLock(isOpen);

  const commands = useMemo(() => {
    const base = [
      {
        id: 'create-link',
        label: 'Create Short Link',
        description: 'Open the link creator modal',
        section: 'Actions',
        keywords: 'new shorten url add link modal',
        icon: Plus,
        run: () => navigate('/dashboard/overview', { state: { openCreateLink: Date.now() } }),
      },
      {
        id: 'overview',
        label: 'Overview',
        description: 'Dashboard metrics, usage limits & top links',
        section: 'Navigation',
        keywords: 'dashboard home stats metrics',
        icon: LayoutDashboard,
        run: () => navigate('/dashboard/overview'),
      },
      {
        id: 'links',
        label: 'My Links',
        description: 'Search, manage, edit & copy shortened links',
        section: 'Navigation',
        keywords: 'urls short links list qr',
        icon: LinkIcon,
        run: () => navigate('/dashboard/links'),
      },
      {
        id: 'bio',
        label: 'Bio Settings',
        description: 'Customize your public Link-in-Bio page',
        section: 'Navigation',
        keywords: 'profile page socials theme bio',
        icon: UserCircle,
        run: () => navigate('/dashboard/bio'),
      },
      {
        id: 'settings',
        label: 'Settings',
        description: 'Account profile, security, sessions & billing',
        section: 'Navigation',
        keywords: 'account password security sessions subscription',
        icon: Settings,
        run: () => navigate('/dashboard/settings'),
      },
      {
        id: 'pricing',
        label: 'Pricing',
        description: 'Compare Free, Pro & Business plans',
        section: 'Explore',
        keywords: 'upgrade plan billing pro razorpay',
        icon: Crown,
        run: () => navigate('/pricing'),
      },
      {
        id: 'changelog',
        label: 'Changelog',
        description: 'Latest releases, features & fixes',
        section: 'Explore',
        keywords: 'updates releases version whats new',
        icon: Sparkles,
        run: () => navigate('/changelog'),
      },
      {
        id: 'roadmap',
        label: 'Roadmap',
        description: 'Upcoming features & community ideas',
        section: 'Explore',
        keywords: 'ideas vote feedback upcoming',
        icon: Rocket,
        run: () => navigate('/roadmap'),
      },
    ];

    if (isAdmin) {
      base.push({
        id: 'admin-console',
        label: 'Admin Console',
        description: 'Manage users, links, subscriptions & health',
        section: 'Administration',
        keywords: 'admin console moderation monitoring system',
        icon: Shield,
        run: () => navigate('/admin-console/overview'),
      });
    }

    return base;
  }, [isAdmin, navigate]);

  const filteredCommands = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (cmd) =>
        cmd.label.toLowerCase().includes(q) ||
        cmd.description.toLowerCase().includes(q) ||
        cmd.keywords.includes(q) ||
        cmd.section.toLowerCase().includes(q)
    );
  }, [commands, query]);

  const safeActiveIndex =
    filteredCommands.length === 0 ? 0 : Math.min(activeIndex, filteredCommands.length - 1);

  const closePalette = useCallback(() => {
    setIsOpen(false);
  }, []);

  const executeCommand = useCallback(
    (cmd) => {
      if (!cmd) return;
      setIsOpen(false);
      cmd.run();
    },
    []
  );

  // Global Ctrl+K / Cmd+K shortcut (authenticated users only)
  useEffect(() => {
    if (!user) return;

    const handleGlobalKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        if (!isOpen && isTypingTarget(e.target)) return;
        e.preventDefault();
        setIsOpen((prev) => !prev);
      }
    };

    const handleCustomOpen = () => setIsOpen(true);

    document.addEventListener('keydown', handleGlobalKeyDown);
    window.addEventListener('command-palette:open', handleCustomOpen);
    return () => {
      document.removeEventListener('keydown', handleGlobalKeyDown);
      window.removeEventListener('command-palette:open', handleCustomOpen);
    };
  }, [user, isOpen]);

  // Close automatically if user logs out
  useEffect(() => {
    if (!user && isOpen) {
      setIsOpen(false);
    }
  }, [user, isOpen]);

  // Native <dialog> open/close lifecycle with smooth .closing animation & timer cleanup
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;

    const cancelPendingClose = () => {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      if (closeListenerRef.current) {
        dlg.removeEventListener('transitionend', closeListenerRef.current);
        closeListenerRef.current = null;
      }
    };

    if (isOpen) {
      cancelPendingClose();
      dlg.classList.remove('closing');
      setQuery('');
      setActiveIndex(0);
      if (!dlg.open) {
        dlg.showModal();
      }
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    } else if (dlg.open) {
      cancelPendingClose();
      dlg.classList.add('closing');
      const finish = () => {
        cancelPendingClose();
        dlg.classList.remove('closing');
        if (dlg.open) dlg.close();
      };
      const onTransitionEnd = (e) => {
        if (e.target !== dlg) return;
        finish();
      };
      closeListenerRef.current = onTransitionEnd;
      dlg.addEventListener('transitionend', onTransitionEnd);
      closeTimerRef.current = setTimeout(finish, 250);
    }

    return () => {
      cancelPendingClose();
    };
  }, [isOpen]);

  if (!user) return null;

  const supportsClosedBy =
    typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;

  const handlePointerDown = (e) => {
    if (supportsClosedBy) return;
    const dlg = dialogRef.current;
    if (!dlg || e.target !== dlg) {
      pointerDownOutsideRef.current = false;
      return;
    }
    const rect = dlg.getBoundingClientRect();
    pointerDownOutsideRef.current = isPointOutsideRect(e, rect);
  };

  const handlePointerUp = (e) => {
    if (supportsClosedBy || !pointerDownOutsideRef.current) return;
    pointerDownOutsideRef.current = false;
    const dlg = dialogRef.current;
    if (!dlg || e.target !== dlg) return;
    const rect = dlg.getBoundingClientRect();
    if (isPointOutsideRect(e, rect)) {
      closePalette();
    }
  };

  const handleInputKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filteredCommands.length > 0) {
        setActiveIndex((prev) => (prev + 1) % filteredCommands.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filteredCommands.length > 0) {
        setActiveIndex((prev) => (prev - 1 + filteredCommands.length) % filteredCommands.length);
      }
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      executeCommand(filteredCommands[safeActiveIndex]);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-label="Command palette"
      onCancel={(e) => {
        e.preventDefault();
        closePalette();
      }}
      onClose={() => {
        if (isOpen) setIsOpen(false);
      }}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      className="app-dialog w-[min(92vw,34rem)]"
    >
      <div
        data-modal-content
        className="bg-gray-900/98 sm:bg-gray-900/95 sm:backdrop-blur-xl border border-white/10 rounded-2xl shadow-2xl overflow-hidden text-white flex flex-col max-h-[85dvh] overscroll-contain"
      >
        {/* Search Header */}
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-white/10">
          <Search className="w-4 h-4 text-gray-400 shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleInputKeyDown}
            placeholder="Type a command or jump to a page…"
            aria-label="Search commands"
            autoComplete="off"
            spellCheck={false}
            className="flex-1 bg-transparent text-sm text-white placeholder-gray-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={closePalette}
            aria-label="Close command palette"
            className="p-1 rounded-lg text-gray-400 hover:text-white hover:bg-white/10 transition-colors"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Command List */}
        <div className="max-h-[min(60vh,22rem)] overflow-y-auto custom-scrollbar p-2">
          {filteredCommands.length === 0 ? (
            <div className="py-10 text-center text-sm text-gray-500">
              No commands match &ldquo;{query}&rdquo;
            </div>
          ) : (
            <ul role="listbox" aria-label="Available commands" className="space-y-1">
              {filteredCommands.map((cmd, idx) => {
                const Icon = cmd.icon;
                const isSelected = idx === safeActiveIndex;
                return (
                  <li key={cmd.id} role="option" aria-selected={isSelected}>
                    <button
                      type="button"
                      onClick={() => executeCommand(cmd)}
                      onMouseEnter={() => setActiveIndex(idx)}
                      className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left transition-colors ${
                        isSelected
                          ? 'bg-blue-500/20 text-white border border-blue-500/30'
                          : 'text-gray-300 border border-transparent hover:bg-white/5'
                      }`}
                    >
                      <div
                        className={`p-2 rounded-lg shrink-0 ${
                          isSelected
                            ? 'bg-blue-500/20 text-blue-300'
                            : 'bg-white/5 text-gray-400'
                        }`}
                      >
                        <Icon className="w-4 h-4" aria-hidden="true" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-medium truncate">{cmd.label}</div>
                        <div className="text-xs text-gray-400 truncate">{cmd.description}</div>
                      </div>
                      <span className="text-[10px] uppercase tracking-wider text-gray-500 shrink-0 hidden sm:inline">
                        {cmd.section}
                      </span>
                      {isSelected && (
                        <CornerDownLeft
                          className="w-3.5 h-3.5 text-blue-300 shrink-0"
                          aria-hidden="true"
                        />
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Footer Hints */}
        <div className="flex items-center justify-between px-4 py-2.5 border-t border-white/10 bg-black/20 text-[11px] text-gray-500">
          <div className="flex items-center gap-3">
            <span>
              <kbd className="px-1.5 py-0.5 rounded bg-white/5 border border-white/10 text-gray-300 font-mono">
                ↑↓
              </kbd>{' '}
              Navigate
            </span>
            <span>
              <kbd className="px-1.5 py-0.5 rounded bg-white/5 border border-white/10 text-gray-300 font-mono">
                ↵
              </kbd>{' '}
              Select
            </span>
            <span>
              <kbd className="px-1.5 py-0.5 rounded bg-white/5 border border-white/10 text-gray-300 font-mono">
                Esc
              </kbd>{' '}
              Close
            </span>
          </div>
          <span className="hidden sm:inline">Ctrl+K / ⌘K</span>
        </div>
      </div>
    </dialog>
  );
}
