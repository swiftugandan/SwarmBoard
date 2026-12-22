import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
  meta?: string;
  leading?: React.ReactNode;
  disabled?: boolean;
}

export interface SelectProps<T extends string = string> {
  id?: string;
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  variant?: 'default' | 'subtle';
  size?: 'sm' | 'md';
  align?: 'left' | 'right';
  mono?: boolean;
  menuMinWidth?: number;
  className?: string;
  /** Optional custom leading node rendered inside trigger (overrides selected option's leading) */
  triggerLeading?: React.ReactNode;
}

interface MenuCoords {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  placement: 'bottom' | 'top';
}

export function Select<T extends string = string>({
  id,
  value,
  options,
  onChange,
  placeholder = 'Select...',
  ariaLabel,
  disabled = false,
  variant = 'default',
  size = 'md',
  align = 'left',
  mono = false,
  menuMinWidth,
  className = '',
  triggerLeading,
}: SelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [coords, setCoords] = useState<MenuCoords | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const typeaheadRef = useRef<{ buffer: string; timer: ReturnType<typeof setTimeout> | null }>({
    buffer: '',
    timer: null,
  });

  const listboxId = useId();
  const selectedIndex = options.findIndex((o) => o.value === value);
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;

    const rect = trigger.getBoundingClientRect();
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const gap = 6;
    const edgePad = 8;

    const desiredWidth = Math.max(rect.width, menuMinWidth ?? 0);
    const width = Math.min(desiredWidth, viewportW - edgePad * 2);

    let left = align === 'right' ? rect.right - width : rect.left;
    if (left + width > viewportW - edgePad) {
      left = Math.max(edgePad, viewportW - edgePad - width);
    }
    if (left < edgePad) {
      left = edgePad;
    }

    const spaceBelow = viewportH - rect.bottom - gap - edgePad;
    const spaceAbove = rect.top - gap - edgePad;
    const estimatedHeight = Math.min(options.length * 42 + 12, 280);

    const openUpward = spaceBelow < Math.min(estimatedHeight, 180) && spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, Math.min(280, openUpward ? spaceAbove : spaceBelow));
    const top = openUpward ? Math.max(edgePad, rect.top - gap) : rect.bottom + gap;

    setCoords({
      top,
      left,
      width,
      maxHeight,
      placement: openUpward ? 'top' : 'bottom',
    });
  }, [align, menuMinWidth, options.length]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onScrollOrResize = () => updatePosition();
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        triggerRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const handleWindowEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleWindowEscape, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleWindowEscape, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const initialIdx =
      selectedIndex >= 0 && !options[selectedIndex]?.disabled
        ? selectedIndex
        : options.findIndex((o) => !o.disabled);
    setHighlightedIndex(initialIdx);
  }, [open, selectedIndex, options]);

  useEffect(() => {
    if (!open || highlightedIndex < 0) return;
    optionRefs.current[highlightedIndex]?.scrollIntoView({ block: 'nearest' });
  }, [open, highlightedIndex]);

  useEffect(() => {
    return () => {
      if (typeaheadRef.current.timer) {
        clearTimeout(typeaheadRef.current.timer);
      }
    };
  }, []);

  const findNextEnabled = (start: number, delta: 1 | -1): number => {
    if (options.length === 0) return -1;
    let idx = start;
    for (let i = 0; i < options.length; i++) {
      idx = (idx + delta + options.length) % options.length;
      if (!options[idx]?.disabled) return idx;
    }
    return -1;
  };

  const commitOption = (opt: SelectOption<T>) => {
    if (opt.disabled) return;
    if (opt.value !== value) {
      onChange(opt.value);
    }
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;

    if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
      } else {
        setHighlightedIndex((prev) => findNextEnabled(prev < 0 ? -1 : prev, 1));
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
      } else {
        setHighlightedIndex((prev) => findNextEnabled(prev < 0 ? 0 : prev, -1));
      }
      return;
    }

    if (e.key === 'Home' && open) {
      e.preventDefault();
      const first = options.findIndex((o) => !o.disabled);
      if (first >= 0) setHighlightedIndex(first);
      return;
    }

    if (e.key === 'End' && open) {
      e.preventDefault();
      for (let i = options.length - 1; i >= 0; i--) {
        if (!options[i]?.disabled) {
          setHighlightedIndex(i);
          break;
        }
      }
      return;
    }

    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
      } else if (highlightedIndex >= 0 && options[highlightedIndex]) {
        commitOption(options[highlightedIndex]);
      }
      return;
    }

    if (e.key === 'Tab' && open) {
      setOpen(false);
      return;
    }

    // Type-ahead jump when typing printable characters
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const ta = typeaheadRef.current;
      ta.buffer += e.key.toLowerCase();
      if (ta.timer) clearTimeout(ta.timer);
      ta.timer = setTimeout(() => {
        ta.buffer = '';
      }, 500);

      const matchIdx = options.findIndex(
        (o) => !o.disabled && o.label.toLowerCase().startsWith(ta.buffer)
      );
      if (matchIdx >= 0) {
        if (!open) {
          commitOption(options[matchIdx]);
        } else {
          setHighlightedIndex(matchIdx);
        }
      }
    }
  };

  const sizeStyles =
    size === 'sm'
      ? variant === 'subtle'
        ? 'px-2 py-1 text-xs gap-1.5 rounded-lg'
        : 'px-2.5 py-1.5 text-xs gap-2 rounded-lg'
      : variant === 'subtle'
        ? 'px-2.5 py-1.5 text-xs gap-2 rounded-lg'
        : 'px-3 py-2 text-xs gap-2 rounded-lg';

  const variantStyles =
    variant === 'subtle'
      ? open
        ? 'bg-slate-100 text-slate-900'
        : 'bg-transparent text-slate-800 hover:bg-slate-100/80 hover:text-slate-900'
      : open
        ? 'bg-white border border-slate-900 text-slate-900 ring-2 ring-slate-900/10'
        : 'bg-white border border-slate-200 text-slate-900 hover:border-slate-300 shadow-2xs';

  const leadingNode = triggerLeading !== undefined ? triggerLeading : selectedOption?.leading;

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => {
          if (!disabled) setOpen((v) => !v);
        }}
        onKeyDown={handleKeyDown}
        className={`inline-flex items-center justify-between transition-colors select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${sizeStyles} ${variantStyles} ${
          mono ? 'font-mono tabular-nums' : ''
        } ${className}`}
      >
        <span className="flex items-center gap-2 min-w-0 flex-1 text-left">
          {leadingNode && <span className="shrink-0 flex items-center">{leadingNode}</span>}
          <span
            className={`truncate ${
              selectedOption ? 'font-medium text-slate-900' : 'text-slate-400'
            }`}
          >
            {selectedOption ? selectedOption.label : placeholder}
          </span>
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180 text-slate-700' : ''
          }`}
          aria-hidden="true"
        />
      </button>

      {open &&
        coords &&
        createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel}
            style={{
              position: 'fixed',
              top: coords.top,
              left: coords.left,
              width: coords.width,
              maxHeight: coords.maxHeight,
              transform: coords.placement === 'top' ? 'translateY(-100%)' : undefined,
            }}
            className="z-[70] bg-white border border-slate-200/90 rounded-xl shadow-lg shadow-slate-900/10 py-1 overflow-y-auto overscroll-contain focus:outline-none"
          >
            {options.length === 0 ? (
              <div className="px-3 py-2 text-xs text-slate-400">No options</div>
            ) : (
              options.map((opt, idx) => {
                const isSelected = opt.value === value;
                const isHighlighted = idx === highlightedIndex;
                return (
                  <button
                    key={opt.value}
                    ref={(el) => {
                      optionRefs.current[idx] = el;
                    }}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={opt.disabled}
                    onMouseEnter={() => {
                      if (!opt.disabled) setHighlightedIndex(idx);
                    }}
                    onMouseDown={(e) => {
                      // Prevent trigger blur flicker before selection commits
                      e.preventDefault();
                    }}
                    onClick={() => commitOption(opt)}
                    className={`w-full px-2.5 py-2 text-left flex items-center justify-between gap-2.5 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                      isHighlighted
                        ? 'bg-slate-100/90 text-slate-900'
                        : isSelected
                          ? 'bg-slate-50/70 text-slate-900'
                          : 'text-slate-700'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      {opt.leading && (
                        <span className="shrink-0 flex items-center">{opt.leading}</span>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`text-xs truncate ${
                              isSelected ? 'font-semibold text-slate-900' : 'font-medium text-slate-800'
                            } ${mono ? 'font-mono tabular-nums' : ''}`}
                          >
                            {opt.label}
                          </span>
                          {opt.meta && (
                            <span className="text-[10px] font-mono text-slate-400 shrink-0">
                              {opt.meta}
                            </span>
                          )}
                        </div>
                        {opt.description && (
                          <div className="text-[11px] text-slate-500 truncate mt-0.5">
                            {opt.description}
                          </div>
                        )}
                      </div>
                    </div>
                    <span className="w-4 shrink-0 flex items-center justify-end">
                      {isSelected && <Check className="w-3.5 h-3.5 text-slate-900" />}
                    </span>
                  </button>
                );
              })
            )}
          </div>,
          document.body
        )}
    </>
  );
}
