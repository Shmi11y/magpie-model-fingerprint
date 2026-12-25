import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { CaretDown } from '@phosphor-icons/react';

export type AppMenuOption = { value: string; label: string; detail?: string; group?: string };

type AppMenuProps = {
  label: string;
  value: string;
  placeholder?: string;
  search?: { placeholder: string; empty: string };
  options: AppMenuOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
};

/** A Magpie-style listbox trigger, with native keyboard semantics. */
export function AppMenu({
  label,
  value,
  placeholder,
  search,
  options: choices,
  onChange,
  disabled = false,
}: AppMenuProps) {
  const id = useId();
  const listId = `app-menu-${id.replace(/:/g, '')}`;
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const options =
    search && term
      ? choices.filter((option) => (option.label + ' ' + option.value).toLowerCase().includes(term))
      : choices;
  const keyboardNavigation = useRef(true);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);
  const selected = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  const [active, setActive] = useState(selected);

  useEffect(() => setActive(selected), [selected]);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      if (!button.current || !list.current) return;
      const rect = button.current.getBoundingClientRect();
      const margin = 8;
      const gap = 4;
      const hasRich = choices.some((o) => o.group || o.detail);
      const width = Math.min(
        Math.max(rect.width, search ? 300 : hasRich ? 268 : 180),
        Math.max(0, window.innerWidth - margin * 2),
      );
      const below = Math.max(0, window.innerHeight - rect.bottom - gap - margin);
      const above = Math.max(0, rect.top - gap - margin);
      const desired = Math.min(280, list.current.scrollHeight + 2);
      const upward = below < desired && above > below;
      const maxHeight = Math.min(280, upward ? above : below);
      const height = Math.min(desired, maxHeight);
      setPosition({
        top: upward ? rect.top - gap - height : rect.bottom + gap,
        left: Math.max(margin, Math.min(rect.left, window.innerWidth - margin - width)),
        width,
        maxHeight,
      });
    };
    place();
    window.addEventListener('resize', place);
    const onScroll = (event: Event) => {
      if (event.target !== list.current) place();
    };
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, options.length, query, search?.placeholder]);
  useEffect(() => {
    if (open) (searchInput.current ?? list.current)?.focus({ preventScroll: true });
    else setQuery('');
  }, [open]);
  useEffect(() => {
    if (!open || !list.current || !keyboardNavigation.current) return;
    const option = list.current.querySelector<HTMLElement>(`[id="${listId}-option-${active}"]`);
    if (!option) return;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    const inset = searchInput.current?.parentElement?.offsetHeight ?? 0;
    if (top < list.current.scrollTop + inset) list.current.scrollTop = top - inset;
    else if (bottom > list.current.scrollTop + list.current.clientHeight)
      list.current.scrollTop = bottom - list.current.clientHeight;
  }, [active, listId, open, query]);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: MouseEvent | PointerEvent) => {
      if (
        !root.current?.contains(event.target as Node) &&
        !list.current?.contains(event.target as Node)
      )
        setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);

  const choose = (next: number) => {
    const option = options[next];
    if (!option) return;
    setActive(next);
    onChange(option.value);
    setOpen(false);
    button.current?.focus();
  };

  const move = (delta: number) => {
    if (!options.length) return;
    setActive((current) => (current + delta + options.length) % options.length);
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (search && !['Escape', 'ArrowUp', 'ArrowDown', 'Enter', 'Tab'].includes(event.key)) return;
    keyboardNavigation.current = true;
    if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      button.current?.focus();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault();
      move(1);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      event.preventDefault();
      if (!open) setOpen(true);
      move(-1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActive(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActive(Math.max(0, options.length - 1));
    } else if (event.key === 'Tab') {
      setOpen(false);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      choose(active);
    }
  };

  return (
    <div className="app-menu" ref={root}>
      <button
        ref={button}
        type="button"
        className="app-menu-trigger"
        aria-label={label}
        aria-haspopup="listbox"
        aria-controls={listId}
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          keyboardNavigation.current = true;
          setActive(selected);
          setOpen((current) => !current);
        }}
        onKeyDown={(event) => {
          if (
            event.key === 'ArrowDown' ||
            event.key === 'ArrowUp' ||
            event.key === 'Enter' ||
            event.key === ' '
          ) {
            event.preventDefault();
            keyboardNavigation.current = true;
            setActive(selected);
            setOpen(true);
          } else if (event.key === 'Escape') {
            setOpen(false);
          }
        }}
      >
        {(() => {
          const matched = choices.find((option) => option.value === value);
          return (
            <span className={!matched && placeholder ? 'is-placeholder' : undefined}>
              {matched?.label ?? placeholder ?? value}
            </span>
          );
        })()}
        <span className="app-menu-chevron" aria-hidden="true">
          <CaretDown size={11} weight="bold" />
        </span>
      </button>
      {open &&
        createPortal(
          <div
            id={search ? undefined : listId}
            ref={list}
            className="app-menu-list"
            role={search ? undefined : 'listbox'}
            aria-label={search ? undefined : label}
            aria-activedescendant={search ? undefined : `${listId}-option-${active}`}
            tabIndex={search ? undefined : 0}
            style={position ? { ...position, visibility: 'visible' } : { visibility: 'hidden' }}
            onKeyDown={onListKeyDown}
            onBlur={(event) => {
              if (
                !root.current?.contains(event.relatedTarget as Node) &&
                !list.current?.contains(event.relatedTarget as Node)
              )
                setOpen(false);
            }}
          >
            {search && (
              <div className="app-menu-search">
                <input
                  ref={searchInput}
                  type="search"
                  role="combobox"
                  aria-expanded="true"
                  aria-controls={listId}
                  aria-activedescendant={options.length ? `${listId}-option-${active}` : undefined}
                  aria-label={search.placeholder}
                  placeholder={search.placeholder}
                  value={query}
                  onChange={(e) => {
                    keyboardNavigation.current = true;
                    setQuery(e.target.value);
                    setActive(0);
                    if (list.current) list.current.scrollTop = 0;
                  }}
                />
              </div>
            )}
            <div
              className="app-menu-options"
              id={search ? listId : undefined}
              role={search ? 'listbox' : undefined}
              aria-label={search ? label : undefined}
            >
              {options.map((option, index) => {
                const showGroup =
                  Boolean(option.group) &&
                  (index === 0 || options[index - 1]?.group !== option.group);
                return (
                  <Fragment key={option.value}>
                    {showGroup && (
                      <div className="app-menu-group" role="presentation">
                        {option.group}
                      </div>
                    )}
                    <button
                      id={`${listId}-option-${index}`}
                      type="button"
                      role="option"
                      aria-selected={option.value === value}
                      className={[
                        option.value === value ? 'selected' : '',
                        index === active ? 'active' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      tabIndex={-1}
                      onMouseMove={(event) => {
                        if (!event.movementX && !event.movementY) return;
                        keyboardNavigation.current = false;
                        setActive(index);
                      }}
                      onClick={() => choose(index)}
                    >
                      <span>
                        {option.label}
                        {option.detail && <small>{option.detail}</small>}
                      </span>
                      {option.value === value && <span aria-hidden="true">✓</span>}
                    </button>
                  </Fragment>
                );
              })}
            </div>
            {search && !options.length && (
              <div className="muted-line" role="status">
                {search.empty}
              </div>
            )}
          </div>,
          root.current?.closest('dialog') ?? document.body,
        )}
    </div>
  );
}
