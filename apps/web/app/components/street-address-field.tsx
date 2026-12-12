// The street address field of the address forms, with suggestions as you type
// (ARIA 1.2 combobox with a listbox popup). Picking a suggestion also fills the
// form's ZIP field and keeps the suggestion's city in a hidden field, so Smarty
// doesn't have to guess between towns that share a ZIP. Without JavaScript, or if
// suggestions are off or fail, it is a plain text field, and the browser's own
// address autofill keeps working.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ZIP_PATTERN, type AddressSuggestion } from "~/lib/constants";

// Long enough to skip lookups between keystrokes of a typist, short enough to feel live.
const DEBOUNCE_MS = 250;

/** Only ask once the text looks like the start of a street address (mirrors the server's check). */
function worthSuggesting(q: string) {
  const t = q.trim();
  return t.length >= 5 && t.length <= 200 && /\d/.test(t) && /\p{L}{3}/u.test(t);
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

/**
 * A pasted multi-line address as one line, joined with commas, or null to let the
 * paste through untouched: one line, or a paste event without clipboard data (some
 * browsers and extensions fire those).
 */
export function joinPastedLines(data: Pick<DataTransfer, "getData"> | null | undefined): string | null {
  const text = data?.getData("text/plain") ?? "";
  if (!/[\r\n]/.test(text)) return null;
  return text
    .split(/[\r\n]+/)
    .map((l) => l.trim().replace(/,$/, ""))
    .filter(Boolean)
    .join(", ");
}

// What may follow a picked street and still be the same address: a unit ("Apt 4",
// "#4", "Ste 300"), or the start of one while it's being typed ("A", "Ap").
const DESIGNATORS = ["apt", "apartment", "unit", "ste", "suite", "fl", "floor", "rm", "room", "bldg", "building", "lot", "spc", "space", "trlr", "dept", "ph", "frnt", "rear", "lowr", "uppr"];
export function onlyAddsUnit(rest: string): boolean {
  if (rest === "") return true;
  if (!/^[\s,]/.test(rest)) return false;
  const r = rest.replace(/^[\s,]+/, "").toLowerCase();
  if (r === "" || /^#\s*[\w-]*$/.test(r)) return true;
  const m = /^([a-z]+)\.?(\s+[\w-]*)?$/.exec(r);
  if (!m) return false;
  // A whole designator may have a number after it; a partial one is still being typed.
  return m[2] !== undefined ? DESIGNATORS.includes(m[1]) : DESIGNATORS.some((d) => d.startsWith(m[1]));
}

// Once the server says suggestions are off (no key), stop asking for this page view.
let suggestionsOff = false;

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

const nativeValue = typeof window === "undefined" ? undefined : Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;

function setFieldValue(form: HTMLFormElement | null, name: string, value: string) {
  const el = form?.elements.namedItem(name);
  if (!(el instanceof HTMLInputElement)) return;
  // The native setter keeps React's change tracking working if a field is ever controlled.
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
  // The picked suggestion. Its town is sent along (hidden) and shown under the
  // field while the street and ZIP still match it, so Smarty doesn't have to
  // choose between towns that share a ZIP. Any other edit drops it for good.
  const picked = useRef<AddressSuggestion | null>(null);
  const [place, setPlace] = useState<{ city: string; state: string } | null>(null);

  function dropPick() {
    picked.current = null;
    setPlace(null);
  }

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

  // A ZIP changed away from the picked one means a different town: drop the pick.
  useEffect(() => {
    const zip = inputRef.current?.form?.elements.namedItem("zip");
    if (!(zip instanceof HTMLInputElement)) return;
    const onZip = () => {
      if (picked.current && zip.value.trim().slice(0, 5) !== picked.current.zip.slice(0, 5)) dropPick();
    };
    zip.addEventListener("input", onZip);
    return () => zip.removeEventListener("input", onZip);
  }, []);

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
    picked.current = s;
    setPlace(s.city ? { city: s.city, state: s.state } : null);
    setFieldValue(input.form, "zip", s.zip);
    close();
    setStatus(`Filled in ${s.label}.`);
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  function onInput(e: React.FormEvent<HTMLInputElement>) {
    const prev = before.current;
    handleText(e.currentTarget.value, looksAutofilled(e.currentTarget, e.nativeEvent, prev));
  }

  function handleText(value: string, autofilled: boolean) {
    before.current = value;
    // The text changed, so nothing is highlighted any more: Enter submits what's typed.
    setActive(-1);
    const keepsPick = picked.current !== null && value.startsWith(picked.current.street) && onlyAddsUnit(value.slice(picked.current.street.length));
    if (!keepsPick) dropPick();
    if (autofilled || keepsPick) {
      // Autofill filled the whole address, or the person is adding a unit to a
      // picked one. Stay out of the way.
      close();
      return;
    }
    request(value);
  }

  // A pasted multi-line address would lose its line breaks ("123 Main StApt 4"):
  // join the lines with commas instead.
  function onPaste(e: React.ClipboardEvent<HTMLInputElement>) {
    const joined = joinPastedLines(e.clipboardData);
    if (joined === null) return;
    e.preventDefault();
    // insertText keeps undo working and fires a normal input event.
    if (!document.execCommand("insertText", false, joined)) {
      const input = e.currentTarget;
      input.setRangeText(joined, input.selectionStart ?? input.value.length, input.selectionEnd ?? input.value.length, "end");
      handleText(input.value, false);
    }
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
    // In another site's frame that grows to fit (embed.js), the frame is as tall as
    // its content: measuring against it only shrinks the list. Use a fixed height.
    if (window.parent !== window) {
      if (listRef.current) listRef.current.style.maxHeight = "240px";
      return;
    }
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
        autoComplete="address-line1"
        placeholder={placeholder}
        defaultValue={defaultValue}
        className={inputClassName}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-activedescendant={expanded && active >= 0 ? `${id}-opt-${active}` : undefined}
        aria-describedby={place ? `${id}-place` : undefined}
        onInput={onInput}
        onPaste={onPaste}
        onKeyDown={onKeyDown}
        onBlur={cancelPending}
        onClick={() => {
          // Tapping the field again (say after the keyboard's Done) brings the list back.
          if (!open && items.length && list.forQuery === currentQuery()) setOpen(true);
        }}
      />
      <input type="hidden" name="city" value={place?.city ?? ""} />
      {place && (
        <p id={`${id}-place`} className="text-[13.5px] leading-snug font-normal text-muted">
          {[place.city, place.state].filter(Boolean).join(", ")}
        </p>
      )}
      <div
        ref={popupRef}
        hidden={!expanded}
        // Keep focus in the field while using the list (or its scrollbar).
        onMouseDown={(e) => e.preventDefault()}
        className="absolute top-full right-0 left-0 z-30 mt-1 overflow-hidden rounded-[6px] border border-field bg-overlay font-normal shadow-[0_14px_34px_-12px_rgba(0,0,0,0.3)]"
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
                  ? "bg-sand shadow-[inset_3px_0_0_var(--color-ink)] forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[Highlight] forced-colors:outline-solid"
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
      </div>
      <p className="sr-only" role="status" aria-live="polite">
        {status}
      </p>
    </div>
  );
}

/** Street and ZIP on one row when the form has room (street wide, ZIP narrow), and
 * stacked when it doesn't, as on phones. It wraps on the space the form actually has,
 * so a narrow sidebar or embed stacks too, without a viewport breakpoint. */
export function AddressRow({ children, gapY = "gap-y-3.5" }: { children: ReactNode; gapY?: string }) {
  return (
    <div className={`flex flex-wrap items-start gap-x-3 ${gapY} [&>*:first-child]:min-w-[min(100%,16rem)] [&>*:first-child]:flex-[1_1_16rem]`}>
      {children}
    </div>
  );
}

/** The ZIP field that goes beside (or under) StreetAddressField. No unit field: every unit at
 * an address is in the same district, and Smarty finds the rest from street + ZIP. */
export function ZipField({
  labelClassName,
  inputClassName,
  defaultZip,
  placeholder,
}: {
  labelClassName: string;
  inputClassName: string;
  defaultZip?: string;
  placeholder?: string;
}) {
  return (
    <label className={`${labelClassName} w-[8rem] max-w-full flex-none`}>
      ZIP
      <input
        name="zip"
        required
        inputMode="numeric"
        autoComplete="postal-code"
        placeholder={placeholder}
        pattern={ZIP_PATTERN}
        title="A 5-digit ZIP code, like 20500"
        defaultValue={defaultZip}
        className={inputClassName}
      />
    </label>
  );
}
