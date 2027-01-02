import { useState, useRef, useEffect } from 'react';
import {
  ChevronDown,
  Search,
  Layers,
  Link as LinkIcon,
  Check,
  X,
} from 'lucide-react';
import { prefetchLinkAnalytics } from '../../utils/prefetch';

const LinkSwitcherDropdown = ({
  links = [],
  selectedShortId = null,
  selectedUrl = null,
  onSelect,
  userId = null,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef(null);
  const searchInputRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return undefined;
    searchInputRef.current?.focus();

    const handleClickOutside = (event) => {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const normalizedLinks = Array.isArray(links) ? links : [];
  const trimmed = query.trim().toLowerCase();
  const filteredLinks = trimmed
    ? normalizedLinks.filter((item) => {
        const slug = String(item.customAlias || item.shortId || '').toLowerCase();
        const sid = String(item.shortId || '').toLowerCase();
        const title = String(item.title || '').toLowerCase();
        const orig = String(item.originalUrl || '').toLowerCase();
        return (
          slug.includes(trimmed) ||
          sid.includes(trimmed) ||
          title.includes(trimmed) ||
          orig.includes(trimmed)
        );
      })
    : normalizedLinks;

  const activeEntry = selectedShortId
    ? normalizedLinks.find(
        (l) => l.shortId === selectedShortId || l.customAlias === selectedShortId
      ) || selectedUrl
    : null;

  const currentLabel = selectedShortId
    ? activeEntry?.title
      ? `${activeEntry.title} (/${activeEntry.customAlias || activeEntry.shortId || selectedShortId})`
      : `/${activeEntry?.customAlias || activeEntry?.shortId || selectedShortId}`
    : 'All Links (Complete View)';

  const handleChoose = (slug) => {
    setIsOpen(false);
    setQuery('');
    onSelect(slug);
  };

  return (
    <div ref={containerRef} className="relative w-full sm:w-auto sm:min-w-[260px] sm:max-w-sm">
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-label="Switch analytics scope between all links or an individual link"
        className="w-full flex items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-xl text-sm font-medium text-white bg-white/[0.06] hover:bg-white/[0.1] border border-white/15 transition-colors min-h-[42px]"
      >
        <span className="flex items-center gap-2 min-w-0">
          {selectedShortId ? (
            <LinkIcon size={15} className="text-blue-400 shrink-0" aria-hidden="true" />
          ) : (
            <Layers size={15} className="text-purple-400 shrink-0" aria-hidden="true" />
          )}
          <span className="truncate">{currentLabel}</span>
        </span>
        <ChevronDown
          size={16}
          className={`text-gray-400 shrink-0 transition-transform duration-200 ${
            isOpen ? 'rotate-180' : ''
          }`}
          aria-hidden="true"
        />
      </button>

      {isOpen && (
        <div
          role="listbox"
          aria-label="Select link for analytics"
          className="absolute left-0 right-0 sm:right-auto sm:w-96 max-w-[calc(100vw-2rem)] mt-2 z-50 rounded-2xl border border-white/15 bg-gray-950/95 backdrop-blur-xl shadow-2xl overflow-hidden"
        >
          {/* Search Bar */}
          <div className="p-2.5 border-b border-white/10">
            <div className="relative flex items-center">
              <Search
                size={14}
                className="absolute left-3 text-gray-400 pointer-events-none"
                aria-hidden="true"
              />
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by alias, title, or URL…"
                aria-label="Filter links"
                className="w-full pl-8 pr-8 py-2 rounded-xl bg-white/5 border border-white/10 text-xs text-white placeholder-gray-500 focus:outline-none focus:border-blue-500/60"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2.5 text-gray-400 hover:text-white"
                >
                  <X size={13} />
                </button>
              )}
            </div>
          </div>

          {/* Options List */}
          <div className="max-h-72 overflow-y-auto p-1.5 space-y-0.5">
            {/* Complete Account-Wide View Option */}
            <button
              type="button"
              role="option"
              aria-selected={!selectedShortId}
              onClick={() => handleChoose(null)}
              className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-left transition-colors ${
                !selectedShortId
                  ? 'bg-purple-500/15 text-white border border-purple-500/30'
                  : 'text-gray-200 hover:bg-white/5'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="p-1.5 rounded-lg bg-purple-500/20 text-purple-300 shrink-0">
                  <Layers size={14} aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-semibold truncate">All Links (Complete View)</p>
                  <p className="text-[11px] text-gray-400 truncate">
                    Account-wide traffic, top links &amp; attribution
                  </p>
                </div>
              </div>
              {!selectedShortId && <Check size={15} className="text-purple-400 shrink-0" />}
            </button>

            {normalizedLinks.length > 0 && (
              <div className="px-3 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                Individual Links ({filteredLinks.length})
              </div>
            )}

            {filteredLinks.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-gray-500">
                {normalizedLinks.length === 0
                  ? 'Create a link to view individual link analytics.'
                  : 'No links match your search.'}
              </div>
            ) : (
              filteredLinks.map((item) => {
                const slug = item.customAlias || item.shortId;
                const isSelected =
                  Boolean(selectedShortId) &&
                  (selectedShortId === item.shortId || selectedShortId === item.customAlias);
                return (
                  <button
                    key={item._id || slug}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => handleChoose(slug)}
                    onMouseEnter={() => prefetchLinkAnalytics(slug, userId)}
                    onFocus={() => prefetchLinkAnalytics(slug, userId)}
                    className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-xl text-left transition-colors ${
                      isSelected
                        ? 'bg-blue-500/15 text-white border border-blue-500/30'
                        : 'text-gray-200 hover:bg-white/5'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-xs font-mono text-blue-400 shrink-0">/{slug}</span>
                        {item.title && (
                          <span className="text-xs text-gray-300 truncate">· {item.title}</span>
                        )}
                      </div>
                      {item.originalUrl && (
                        <p className="text-[11px] text-gray-500 truncate mt-0.5">
                          {item.originalUrl}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {typeof item.clicks === 'number' && (
                        <span className="text-[11px] font-mono text-gray-400">
                          {item.clicks.toLocaleString()}
                        </span>
                      )}
                      {isSelected && <Check size={14} className="text-blue-400" />}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default LinkSwitcherDropdown;
