// The street address field of the address forms, with suggestions as you type
// (ARIA 1.2 combobox with a listbox popup). Picking a suggestion also fills the
// form's city and ZIP fields. Without JavaScript, or if suggestions fail, it is
// a plain text field, and the browser's own address autofill keeps working.
import { useEffect, useId, useRef, useState } from "react";
import type { AddressSuggestion } from "~/lib/constants";

const DEBOUNCE_MS = 180;

/** Only ask once the text looks like the start of a street address (mirrors the server's check). */
function worthSuggesting(q: string) {
  const t = q.trim();
  return t.length >= 4 && t.length <= 200 && /\d/.test(t) && /\p{L}{2}/u.test(t);
}

// Typing, deleting, pasting or dictating. Browser autofill and password-manager
// fills send no inputType (or a replacement), and must not pop up suggestions.
const TYPED = /^(insert(Text|CompositionText|FromPaste|FromDrop|FromYank)|delete)/;

function setFieldValue(form: HTMLFormElement | null, name: string, value: string) {
  const el = form?.elements.namedItem(name);
  if (!(el instanceof HTMLInputElement) || !value) return;
  el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

export function StreetAddressField({
  className,
  inputClassName,
  label = "Street address",
  placeholder,
  defaultValue,
  id: idProp,
}: {
  className: string;
  inputClassName: string;
  label?: string;
  placeholder?: string;
  defaultValue?: string;
  id?: string;
}) {
  const auto = useId();
  const id = idProp ?? `street-${auto}`;
  const listId = `${id}-list`;
  const inputRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<AddressSuggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [status, setStatus] = useState("");
  const cache = useRef(new Map<string, AddressSuggestion[]>());
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const inflight = useRef<AbortController | null>(null);
  // What the field held right after a pick, so adding "Apt 4" doesn't reopen the list.
  const picked = useRef<string | null>(null);

  useEffect(
    () => () => {
      clearTimeout(timer.current);
      inflight.current?.abort();
    },
    [],
  );

  function close() {
    setOpen(false);
    setActive(-1);
  }

  function show(q: string, list: AddressSuggestion[]) {
    // Ignore answers for text the person has since changed.
    if (inputRef.current?.value.trim() !== q || document.activeElement !== inputRef.current) return;
    setItems(list);
    setActive(-1);
    setOpen(list.length > 0);
    setStatus(
      list.length === 0
        ? ""
        : `${list.length} ${list.length === 1 ? "address" : "addresses"} found. Use the up and down arrows to choose one, or keep typing.`,
    );
  }

  function request(raw: string) {
    clearTimeout(timer.current);
    inflight.current?.abort();
    const q = raw.trim();
    if (!worthSuggesting(q)) {
      close();
      setStatus("");
      return;
    }
    const hit = cache.current.get(q.toLowerCase());
    if (hit) return show(q, hit);
    timer.current = setTimeout(async () => {
      const ctrl = new AbortController();
      inflight.current = ctrl;
      try {
        const res = await fetch(`/api/address-suggest?q=${encodeURIComponent(q)}`, { signal: ctrl.signal });
        const body = res.ok ? ((await res.json()) as { suggestions?: AddressSuggestion[] }) : null;
        const list = body?.suggestions ?? [];
        if (res.ok) cache.current.set(q.toLowerCase(), list);
        show(q, list);
      } catch {
        // Aborted or offline: the field still works as plain text.
      }
    }, DEBOUNCE_MS);
  }

  function choose(s: AddressSuggestion) {
    const input = inputRef.current;
    if (!input) return;
    input.value = s.street;
    picked.current = s.street;
    setFieldValue(input.form, "city", s.city);
    setFieldValue(input.form, "zip", s.zip);
    clearTimeout(timer.current);
    inflight.current?.abort();
    close();
    setStatus(`Filled in ${s.label}. Add an apartment or unit number if you have one.`);
    input.focus();
    // Caret at the end, ready for a unit number.
    input.setSelectionRange(input.value.length, input.value.length);
  }

  function onInput(e: React.FormEvent<HTMLInputElement>) {
    const value = e.currentTarget.value;
    const kind = (e.nativeEvent as InputEvent).inputType ?? "";
    if (!TYPED.test(kind)) {
      // Autofill: the browser filled the whole address. Stay out of the way.
      clearTimeout(timer.current);
      close();
      return;
    }
    if (picked.current && value.startsWith(picked.current)) {
      close();
      return;
    }
    picked.current = null;
    request(value);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    switch (e.key) {
      case "ArrowDown":
        if (!items.length) return;
        e.preventDefault();
        if (!open) {
          setOpen(true);
          setActive(0);
        } else setActive((a) => (a + 1) % items.length);
        break;
      case "ArrowUp":
        if (!open || !items.length) return;
        e.preventDefault();
        setActive((a) => (a <= 0 ? items.length - 1 : a - 1));
        break;
      case "Enter":
        if (open && active >= 0 && items[active]) {
          e.preventDefault();
          choose(items[active]);
        }
        break;
      case "Escape":
        if (open) {
          e.preventDefault();
          close();
        }
        break;
      case "Tab":
        close();
        break;
    }
  }

  // Keep the highlighted option visible when the list scrolls.
  useEffect(() => {
    if (active < 0) return;
    document.getElementById(`${id}-opt-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active, id]);

  const expanded = open && items.length > 0;
  const popupRef = useRef<HTMLDivElement>(null);

  // On phones the on-screen keyboard can hide the list. When it opens, scroll
  // just enough to show it, without pushing the field off the top.
  useEffect(() => {
    if (!expanded) return;
    const vv = window.visualViewport;
    const popup = popupRef.current?.getBoundingClientRect();
    const field = inputRef.current?.getBoundingClientRect();
    if (!vv || !popup || !field) return;
    const overflow = popup.bottom - vv.height + 8;
    if (overflow > 0) window.scrollBy({ top: Math.min(overflow, field.top - 12), behavior: "smooth" });
  }, [expanded]);

  return (
    <div className={`${className} relative`}>
      <label htmlFor={id}>{label}</label>
      <input
        ref={inputRef}
        id={id}
        name="street"
        required
        autoComplete="street-address"
        placeholder={placeholder}
        defaultValue={defaultValue}
        className={inputClassName}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-activedescendant={expanded && active >= 0 ? `${id}-opt-${active}` : undefined}
        onInput={onInput}
        onKeyDown={onKeyDown}
        onBlur={close}
      />
      <div
        ref={popupRef}
        hidden={!expanded}
        className="absolute top-full right-0 left-0 z-30 mt-1 overflow-hidden rounded-[6px] border border-field bg-white font-normal shadow-[0_14px_34px_-12px_rgba(43,43,46,0.28)]"
      >
        <ul id={listId} role="listbox" aria-label="Address suggestions" className="max-h-[min(55vh,330px)] overflow-y-auto py-1">
          {items.map((s, i) => (
            <li
              key={s.label}
              id={`${id}-opt-${i}`}
              role="option"
              aria-selected={i === active}
              // Keep focus in the field, so a click doesn't count as leaving it.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(s)}
              onMouseMove={() => active !== i && setActive(i)}
              className={`flex min-h-[46px] cursor-pointer flex-col justify-center px-3.5 py-2 text-[15px] leading-snug ${
                i === active ? "bg-sand shadow-[inset_3px_0_0_#2B2B2E]" : ""
              }`}
            >
              <span className="text-ink">{s.street}</span>
              <span className="text-[13.5px] text-muted">
                {[s.city, [s.state, s.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ")}
              </span>
            </li>
          ))}
        </ul>
        <p className="border-t border-line bg-[#F9F9FA] px-3.5 py-1.5 text-right text-[12px] text-muted" aria-hidden="true">
          Suggestions by Mapbox
        </p>
      </div>
      <p className="sr-only" role="status" aria-live="polite">
        {status}
      </p>
    </div>
  );
}
