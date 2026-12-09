// The street address field of the address forms, with suggestions as you type
// (ARIA 1.2 combobox with a listbox popup). Picking a suggestion also fills the
// form's city and ZIP fields. Without JavaScript, or if suggestions are off or
// fail, it is a plain text field, and the browser's own address autofill keeps working.
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { AddressSuggestion } from "~/lib/constants";

const DEBOUNCE_MS = 180;

/** Only ask once the text looks like the start of a street address (mirrors the server's check). */
function worthSuggesting(q: string) {
  const t = q.trim();
  return t.length >= 4 && t.length <= 200 && /\d/.test(t) && /\p{L}{2}/u.test(t);
}

// Typing, deleting, pasting, dictating, spellcheck, undo. Browser autofill sends
// no inputType; password-manager extensions send untrusted events.
const TYPED = /^(insert(Text|CompositionText|FromPaste|FromDrop|FromYank|ReplacementText)|delete|history)/;

function looksAutofilled(input: HTMLInputElement, e: InputEvent | Event, before: string): boolean {
  if (!e.isTrusted) return true;
  const kind = (e as InputEvent).inputType ?? "";
  if (!TYPED.test(kind)) return true;
  try {
    if (input.matches(":autofill") || input.matches(":-webkit-autofill")) return true;
  } catch {
    // Older browsers without :autofill.
  }
  // A replacement that fills a whole address at once into an empty field is an
  // autofill, not a spellcheck or dictation fix.
  return kind === "insertReplacementText" && before.trim() === "" && input.value.length > 12;
}

// Once the server says suggestions are off (no key), stop asking for this page view.
let suggestionsOff = false;

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

const nativeValue = typeof window === "undefined" ? undefined : Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;

function setFieldValue(form: HTMLFormElement | null, name: string, value: string) {
  const el = form?.elements.namedItem(name);
  if (!(el instanceof HTMLInputElement)) return;
  // Always set, even to "", so a previous address's city can't linger. The
  // native setter keeps React's change tracking working if a field is ever controlled.
  if (nativeValue) nativeValue.call(el, value);
  else el.value = value;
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
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const before = useRef(defaultValue ?? "");
  const popupRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // `forQuery` is the text these suggestions answer. A closed list only
  // reopens (Arrow Down) if it still matches what's in the field.
  const [list, setList] = useState<{ forQuery: string; items: AddressSuggestion[] }>({ forQuery: "", items: [] });
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [status, setStatus] = useState("");
  const cache = useRef(new Map<string, AddressSuggestion[]>());
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const inflight = useRef<AbortController | null>(null);
  // Bumped whenever pending work must be ignored (new text, Escape, blur, pick, autofill).
  const generation = useRef(0);
  // What the field held right after a pick, so adding "Apt 4" doesn't reopen the list.
  const picked = useRef<string | null>(null);

  const items = list.items;
  const expanded = open && items.length > 0;
  // For answers that arrive after a re-render (the timer's closure is older).
  const shown = useRef(items);
  shown.current = items;

  function cancelPending() {
    generation.current++;
    clearTimeout(timer.current);
    inflight.current?.abort();
    inflight.current = null;
  }

  useEffect(() => cancelPending, []);

  function close() {
    cancelPending();
    setOpen(false);
    setActive(-1);
  }

  function currentQuery() {
    return inputRef.current?.value.trim() ?? "";
  }

  function show(q: string, found: AddressSuggestion[]) {
    if (currentQuery() !== q || document.activeElement !== inputRef.current) return;
    setList({ forQuery: q, items: found });
    // Keep a highlighted address highlighted if it's still in the new list.
    setActive((a) => {
      const was = a >= 0 ? shown.current[a] : undefined;
      return was ? found.findIndex((f) => f.label === was.label) : -1;
    });
    setOpen(found.length > 0);
    setStatus(
      found.length === 0
        ? "No matching addresses. Keep typing, or enter your address yourself."
        : `${found.length} ${found.length === 1 ? "address" : "addresses"} suggested.`,
    );
  }

  function request(raw: string) {
    cancelPending();
    const q = raw.trim();
    if (suggestionsOff || !worthSuggesting(q)) {
      setOpen(false);
      setStatus("");
      return;
    }
    const known = cache.current.get(q.toLowerCase());
    if (known) return show(q, known);
    const gen = generation.current;
    timer.current = setTimeout(async () => {
      const ctrl = new AbortController();
      inflight.current = ctrl;
      try {
        // POST, so what people type never appears in a URL or request log.
        const res = await fetch("/api/address-suggest", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ q }),
          signal: ctrl.signal,
        });
        const body = res.ok ? ((await res.json()) as { enabled?: boolean; suggestions?: AddressSuggestion[] }) : null;
        if (body?.enabled === false) suggestionsOff = true;
        if (gen !== generation.current) return;
        const found = body?.suggestions ?? [];
        if (res.ok) cache.current.set(q.toLowerCase(), found);
        show(q, found);
      } catch {
        // Aborted or offline: the field still works as plain text.
      }
    }, DEBOUNCE_MS);
  }

  function choose(s: AddressSuggestion) {
    const input = inputRef.current;
    if (!input) return;
    if (nativeValue) nativeValue.call(input, s.street);
    else input.value = s.street;
    before.current = s.street;
    picked.current = s.street;
    setFieldValue(input.form, "city", s.city);
    setFieldValue(input.form, "zip", s.zip);
    close();
    setStatus(`Filled in ${s.label}. Add an apartment or unit number if you have one.`);
    input.focus();
    // Caret at the end, ready for a unit number.
    input.setSelectionRange(input.value.length, input.value.length);
  }

  function onInput(e: React.FormEvent<HTMLInputElement>) {
    const value = e.currentTarget.value;
    const prev = before.current;
    before.current = value;
    // The text changed, so nothing is highlighted any more: Enter submits what's typed.
    setActive(-1);
    if (looksAutofilled(e.currentTarget, e.nativeEvent, prev)) {
      // Autofill: the browser filled the whole address. Stay out of the way.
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
        if (expanded) {
          e.preventDefault();
          setActive((a) => (a + 1) % items.length);
        } else if (items.length && list.forQuery === currentQuery()) {
          e.preventDefault();
          setOpen(true);
          setActive(0);
        }
        break;
      case "ArrowUp":
        if (!expanded) return;
        e.preventDefault();
        setActive((a) => (a <= 0 ? items.length - 1 : a - 1));
        break;
      case "Enter":
        // Typing clears the highlight, so this is always an address the person chose with the arrows.
        if (expanded && active >= 0 && items[active]) {
          e.preventDefault();
          choose(items[active]);
        }
        break;
      case "Escape":
        // Also drops a request still on its way, so the list can't pop back up.
        if (expanded) e.preventDefault();
        close();
        break;
      case "Tab":
        close();
        break;
      case "ArrowLeft":
      case "ArrowRight":
      case "Home":
      case "End":
        // Back to editing the text: the caret moves, so nothing stays highlighted.
        setActive(-1);
        break;
    }
  }

  // Close when the person taps or moves focus outside the field and its list.
  // Not on blur: screen readers on phones move into the list without focus,
  // and the iOS keyboard's Done button blurs the field.
  useEffect(() => {
    if (!expanded) return;
    const outside = (e: Event) => {
      if (!wrapRef.current?.contains(e.target as Node)) close();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
    };
  }, [expanded]);

  // Keep the highlighted option visible when the list scrolls.
  useEffect(() => {
    if (active < 0) return;
    document.getElementById(`${id}-opt-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active, id]);

  // Fit the list above the on-screen keyboard. When it opens or changes, scroll
  // just enough to show it (never pushing the field off the top), and cap its
  // height to the room left below the field. Redo this as the keyboard appears.
  useIsoLayoutEffect(() => {
    if (!expanded) return;
    const vv = window.visualViewport;
    function fit(scroll: boolean) {
      const input = inputRef.current;
      const popup = popupRef.current;
      const ul = listRef.current;
      if (!input || !popup || !ul) return;
      const viewTop = vv ? vv.offsetTop : 0;
      const viewBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
      if (scroll) {
        ul.style.maxHeight = "";
        const over = popup.getBoundingClientRect().bottom - viewBottom + 8;
        const room = input.getBoundingClientRect().top - viewTop - 12;
        if (over > 0 && room > 0) window.scrollBy({ top: Math.min(over, room), behavior: "instant" });
      }
      const footer = popup.getBoundingClientRect().height - ul.getBoundingClientRect().height;
      const below = viewBottom - input.getBoundingClientRect().bottom - footer - 14;
      ul.style.maxHeight = `${Math.max(96, Math.min(330, below))}px`;
    }
    fit(true);
    const onResize = () => fit(true);
    const onScroll = () => fit(false);
    vv?.addEventListener("resize", onResize);
    vv?.addEventListener("scroll", onScroll);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      vv?.removeEventListener("resize", onResize);
      vv?.removeEventListener("scroll", onScroll);
      window.removeEventListener("scroll", onScroll);
    };
  }, [expanded, items]);

  return (
    <div ref={wrapRef} className={`${className} relative`}>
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
        onBlur={cancelPending}
        onClick={() => {
          // Tapping the field again (say after the keyboard's Done) brings the list back.
          if (!open && items.length && list.forQuery === currentQuery()) setOpen(true);
        }}
      />
      <div
        ref={popupRef}
        hidden={!expanded}
        // Keep focus in the field while using the list or its link.
        onMouseDown={(e) => e.preventDefault()}
        className="absolute top-full right-0 left-0 z-30 mt-1 overflow-hidden rounded-[6px] border border-field bg-white font-normal shadow-[0_14px_34px_-12px_rgba(43,43,46,0.28)]"
      >
        <ul ref={listRef} id={listId} role="listbox" aria-label="Address suggestions" className="max-h-[330px] overflow-y-auto overscroll-contain py-1">
          {items.map((s, i) => (
            <li
              key={s.label}
              id={`${id}-opt-${i}`}
              role="option"
              aria-selected={i === active}
              onClick={() => choose(s)}
              onMouseMove={() => active !== i && setActive(i)}
              className={`flex min-h-[46px] cursor-pointer flex-col justify-center px-3.5 py-2 text-[15px] leading-snug ${
                i === active
                  ? "bg-sand shadow-[inset_3px_0_0_#2B2B2E] forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[Highlight] forced-colors:outline-solid"
                  : ""
              }`}
            >
              <span className="text-ink">{s.street}</span>
              <span className="sr-only">, </span>
              <span className="text-[13.5px] text-muted">
                {[s.city, [s.state, s.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ")}
              </span>
            </li>
          ))}
        </ul>
        <p className="border-t border-line bg-[#F9F9FA] px-3.5 py-1.5 text-right text-[12px] text-muted">
          <a href="https://www.geoapify.com/" target="_blank" rel="noopener" tabIndex={-1} className="text-muted underline-offset-2 hover:underline">
            Powered by Geoapify
          </a>
        </p>
      </div>
      <p className="sr-only" role="status" aria-live="polite">
        {status}
      </p>
    </div>
  );
}
