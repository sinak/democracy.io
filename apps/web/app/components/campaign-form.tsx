import { ORGANIZER_UPDATES } from "~/lib/constants";
import { useEffect, useRef, useState } from "react";
import { DEFAULT_END_TZ, END_TIME_ZONES, formatEnd, validTimeZone, zonedToUtc } from "~/lib/campaign-end";
import { Form } from "react-router";
import { suggestChangeKind as suggestKind } from "~/lib/letter-diff";
import { FIELD_NAMES, fillFields, officeFields } from "~/lib/office-fields";
import { letterPreview } from "~/lib/letter";
import { LetterParagraphs } from "./letter-preview";
import { ErrorList, buttonOutline, buttonPrimary, inputClass, labelClass } from "./site";

export interface CampaignFormValues {
  title: string;
  summary: string;
  body: string;
  subject: string;
  letter: string;
  issueId: string;
  recipients: "all" | "senate" | "house";
  goal: string;
  allowStories: boolean;
  showPublicLetters: boolean;
  askForUpdates: boolean;
  organizationName: string;
  organizationUrl: string;
  nextStepUrl: string;
  nextStepLabel: string;
  /** "YYYY-MM-DDTHH:MM" in endsTz, or "" for no end. */
  endsAt: string;
  endsTz: string;
}

export const EMPTY_CAMPAIGN: CampaignFormValues = {
  title: "",
  summary: "",
  body: "",
  subject: "",
  letter: "",
  issueId: "",
  recipients: "all",
  goal: "",
  allowStories: true,
  showPublicLetters: true,
  askForUpdates: false,
  organizationName: "",
  organizationUrl: "",
  nextStepUrl: "",
  nextStepLabel: "",
  endsAt: "",
  endsTz: "",
};

export function CampaignForm({
  values,
  issues,
  errors,
  busy,
  mode,
  versionNote,
  original,
  savedEnds,
  archived = false,
}: {
  values: CampaignFormValues;
  issues: Array<{ id: string; name: string }>;
  errors?: string[] | null;
  busy: boolean;
  mode: "create" | "edit-draft" | "edit-published";
  versionNote?: { number: number } | null;
  original?: { subject: string; letter: string } | null;
  /** The end time as saved (not as last submitted), so an untouched field keeps what's saved. */
  savedEnds?: { endsAt: string; endsTz: string };
  /** An ended campaign: offer to reopen it with whatever is on screen. */
  archived?: boolean;
}) {
  const [title, setTitle] = useState(values.title);
  const [letter, setLetter] = useState(values.letter);
  const [subject, setSubject] = useState(values.subject);
  const [org, setOrg] = useState(Boolean(values.organizationName));
  const [recipients, setRecipients] = useState(values.recipients);
  const letterBox = useRef<HTMLTextAreaElement>(null);
  const subjectBox = useRef<HTMLInputElement>(null);
  const target = useRef<"letter" | "subject">("letter");
  function insertField(token: string) {
    const isSubject = target.current === "subject";
    const box = isSubject ? subjectBox.current : letterBox.current;
    if (!box) return;
    const start = box.selectionStart ?? box.value.length;
    const end = box.selectionEnd ?? start;
    const value = box.value.slice(0, start) + token + box.value.slice(end);
    box.focus();
    if (value.length > box.maxLength) return;
    if (isSubject) setSubject(value);
    else setLetter(value);
    requestAnimationFrame(() => box.setSelectionRange(start + token.length, start + token.length));
  }
  const changed = original && (original.letter !== letter || original.subject !== subject);
  const suggestion = changed ? suggestKind(original!.letter, letter, original!.subject, subject) : null;

  return (
    <div className="flex flex-wrap items-start gap-9">
      <Form method="post" className="flex min-w-0 flex-[999_1_600px] flex-col gap-[22px]">
        <ErrorList errors={errors} />
        <label className="flex flex-col gap-1.5 text-[15px] font-semibold">
          Campaign title
          <input name="title" required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Fund school counselors in every public school" className={inputClass} />
        </label>
        <label className="flex flex-col gap-1.5 text-[15px] font-semibold">
          One-line summary <span className="font-normal text-muted">(shown on cards and share previews)</span>
          <input name="summary" maxLength={300} defaultValue={values.summary} className={inputClass} />
        </label>
        <div className="flex flex-wrap gap-4">
          <label className="flex flex-[1_1_240px] flex-col gap-1.5 text-[15px] font-semibold">
            Topic
            <select name="issueId" defaultValue={values.issueId} className={inputClass}>
              <option value="">Choose a topic…</option>
              {issues.map((i) => (
                <option key={i.id} value={i.id}>{i.name}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-[1_1_240px] flex-col gap-1.5 text-[15px] font-semibold">
            Who it goes to
            <select name="recipients" value={recipients} onChange={(e) => setRecipients(e.target.value as CampaignFormValues["recipients"])} className={inputClass}>
              <option value="all">Representative and both senators</option>
              <option value="senate">Senators only</option>
              <option value="house">House representative only</option>
            </select>
          </label>
        </div>
        <label className="flex flex-col gap-1.5 text-[15px] font-semibold">
          Why this matters
          <textarea name="body" rows={5} maxLength={5000} defaultValue={values.body} placeholder="Shown on the campaign page. Explain what's happening and what you're asking Congress to do." className={`${inputClass} leading-relaxed`} />
        </label>
        <label className="flex flex-col gap-1.5 text-[15px] font-semibold">
          Letter subject
          <input ref={subjectBox} onFocus={() => (target.current = "subject")} name="subject" maxLength={200} value={subject} onChange={(e) => setSubject(e.target.value)} className={inputClass} />
        </label>
        <label className="flex flex-col gap-1.5 text-[15px] font-semibold">
          The letter
          <span className="text-[13px] font-normal text-muted">{greetingHint(recipients)} Supporters can send it as written or add their own story.</span>
          <textarea ref={letterBox} onFocus={() => (target.current = "letter")} name="letter" rows={10} maxLength={10000} value={letter} onChange={(e) => setLetter(e.target.value)} className={`${inputClass} leading-relaxed`} />
          <span className="text-[13px] font-normal text-muted">
            {mode === "edit-published"
              ? `Currently letter version ${versionNote?.number ?? 1}.`
              : "You can keep editing after you publish. Small fixes keep the same campaign. Bigger rewrites publish as a new letter version, which congressional offices see as a new campaign; your page and totals carry over."}
          </span>
        </label>

        <div className="flex flex-col gap-2">
          <h3 className="text-[15px] font-semibold">Office fields</h3>
          <p className="text-sm text-body">
            Put the cursor in the subject or letter, then choose a field. We fill it in for each office. [MEMBER] includes the title and last name.
          </p>
          <div className="flex flex-wrap gap-2">
            {FIELD_NAMES.map((name) => (
              <button key={name} type="button" onClick={() => insertField(`[${name}]`)}
                className="min-h-10 cursor-pointer rounded-lg border border-line bg-paper-2 px-3 text-sm font-medium text-link hover:bg-sand">
                [{name}]
              </button>
            ))}
          </div>
          {(subject || letter) && <LetterExamples subject={subject} letter={letter} />}
        </div>

        {mode === "edit-published" && changed && (
          <fieldset className="flex flex-col gap-2.5 rounded-xl border border-line bg-sand p-4">
            <legend className="px-1 text-[15px] font-semibold">How big is this change?</legend>
            <p className="text-sm text-body">
              We suggest <strong>{suggestion === "major" ? "a new version" : "a small fix"}</strong> based on how much changed. If the letter now asks for something
              different, choose a new version.
            </p>
            <label className="flex items-start gap-2.5 text-[15px]">
              <input type="radio" name="changeKind" value="minor" defaultChecked={suggestion === "minor"} className="mt-1 size-4 accent-link" />
              <span><strong>Small fix</strong>: typos or a sentence. Same letter version.</span>
            </label>
            <label className="flex items-start gap-2.5 text-[15px]">
              <input type="radio" name="changeKind" value="major" defaultChecked={suggestion === "major"} className="mt-1 size-4 accent-link" />
              <span><strong>New version</strong>: offices see it as a new campaign. Your page and totals carry over.</span>
            </label>
          </fieldset>
        )}

        <fieldset className="m-0 flex flex-col gap-3 rounded-xl border border-line px-5 pt-3 pb-5">
          <legend className="px-1.5 text-[15px] font-semibold">Settings</legend>
          <Check name="allowStories" defaultChecked={values.allowStories}>Let supporters add their own story to the letter</Check>
          <Check name="showPublicLetters" defaultChecked={values.showPublicLetters}>Show supporters' public letters on the campaign page (they opt in per letter)</Check>
          {ORGANIZER_UPDATES && <Check name="askForUpdates" defaultChecked={values.askForUpdates}>Ask supporters if I may email them updates (opt-in, off for them by default)</Check>}
          <label className="flex flex-wrap items-center gap-2.5 text-[15px]">
            Goal (people who write)
            <input type="number" name="goal" min={1} max={10000000} defaultValue={values.goal} placeholder="500" className="w-[120px] rounded-lg border border-field bg-paper px-2.5 py-2 text-ink placeholder:text-placeholder focus:border-ink" />
          </label>
          <EndField key={`${values.endsAt}|${values.endsTz}`} endsAt={values.endsAt} endsTz={values.endsTz} was={savedEnds ?? values} />
          <label className="flex items-center gap-2.5 text-[15px]">
            <input type="checkbox" checked={org} onChange={(e) => setOrg(e.target.checked)} className="size-4 accent-link" />
            Organized by an organization
          </label>
          {org && (
            <div className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3">
              <label className={labelClass}>Organization name<input name="organizationName" maxLength={100} defaultValue={values.organizationName} className={inputClass} /></label>
              <label className={labelClass}>Website<input name="organizationUrl" type="url" placeholder="https://" defaultValue={values.organizationUrl} className={inputClass} /></label>
            </div>
          )}
        </fieldset>

        <fieldset className="flex flex-col gap-3 rounded-xl border border-line px-5 pt-3 pb-5">
          <legend className="px-1.5 text-[15px] font-semibold">Next step after sending (optional)</legend>
          <p className="text-sm text-muted">
            After people send, we show a button with your link. A note below names the site and explains that you added it and Democracy.io doesn't run it.
          </p>
          <label className={labelClass}>Link
            <input name="nextStepUrl" type="url" maxLength={300} placeholder="https://" defaultValue={values.nextStepUrl} className={inputClass} />
          </label>
          <label className={labelClass}>Button label (optional)
            <input name="nextStepLabel" maxLength={50} placeholder="Learn more" defaultValue={values.nextStepLabel} className={inputClass} />
          </label>
        </fieldset>

        <div className="flex flex-wrap items-center gap-3">
          {mode === "edit-published" && archived ? (
            <>
              <button name="intent" value="republish" className={buttonPrimary} disabled={busy}>Save and reopen</button>
              <button name="intent" value="save" className={buttonOutline} disabled={busy}>Save, keep it ended</button>
            </>
          ) : mode === "edit-published" ? (
            <button name="intent" value="save" className={buttonPrimary} disabled={busy}>Save changes</button>
          ) : (
            <>
              <button name="intent" value="publish" className={buttonPrimary} disabled={busy}>Publish campaign</button>
              <button name="intent" value="draft" className={buttonOutline} disabled={busy} formNoValidate>Save draft</button>
            </>
          )}
          <span className="text-sm text-muted">
            {mode === "edit-published"
              ? "Published campaigns get an automatic content review before they can appear in Trending."
              : "Once it's published, you'll get a link to share and code to put the campaign on your own website. Published campaigns get an automatic content review before they can appear in Trending."}
          </span>
        </div>
      </Form>

      <aside className="flex min-w-0 flex-[1_1_320px] flex-col gap-4">
        <p className="text-[13px] font-semibold tracking-[0.06em] text-muted uppercase">Share preview</p>
        <div className="overflow-hidden rounded-[14px] border border-line">
          <div className="flex h-40 items-end bg-[#2b2b2e] p-[18px]">
            <span className="font-display text-2xl leading-tight font-bold text-white">{title || "Your campaign title"}</span>
          </div>
          <div className="flex flex-col gap-1.5 bg-paper-2 p-4">
            <span className="text-[13px] text-muted">democracy.io/c/…</span>
            <span className="text-[15px] font-semibold">Write to your legislators: {title || "your campaign"}</span>
          </div>
        </div>
        <section className="flex flex-col gap-2 rounded-[14px] border border-line bg-paper-2 p-5">
          <h2 className="font-display text-lg font-semibold">What supporters see</h2>
          <p className="text-sm leading-normal text-body">
            Your page text, the letter, a "Make it my own" option, and a running count. They send to their own legislators. Your results show counts by day, state and district, plus how many sent as written, added their own words or changed the campaign text. Results never include their words or contact details.
          </p>
        </section>
      </aside>
    </div>
  );
}

const examples = [
  officeFields({ chamber: "senate", firstName: "A.", lastName: "Example", state: "IL" }),
  officeFields({ chamber: "house", firstName: "B.", lastName: "Sample", state: "CA" }),
];

function LetterExamples({ subject, letter }: { subject: string; letter: string }) {
  return (
    <section className="mt-2 flex flex-col gap-2" aria-label="Example letters">
      <h3 className="text-[15px] font-semibold">Preview for two example offices</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        {examples.map((fields) => {
          const preview = letterPreview(fillFields(letter, fields));
          return (
            <div key={fields.TITLE} tabIndex={0} className="flex max-h-80 flex-col gap-3 overflow-y-auto rounded-lg border border-line bg-paper-2 p-4 text-sm leading-relaxed wrap-anywhere">
              <p className="font-semibold">{fillFields(subject, fields)}</p>
              <p>Dear {fields.MEMBER},</p>
              <LetterParagraphs text={preview.body} tail={preview.tail} attached={preview.attached} />
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Check({ name, children, defaultChecked }: { name: string; children: React.ReactNode; defaultChecked?: boolean }) {
  return (
    <label className="flex items-start gap-2.5 text-[15px] leading-snug">
      <input type="checkbox" name={name} defaultChecked={defaultChecked} className="mt-0.5 size-4 accent-link" />
      <span>{children}</span>
    </label>
  );
}

function greetingHint(recipients: CampaignFormValues["recipients"]): string {
  const sign = "and sign it with each supporter's name, city and state.";
  if (recipients === "senate") return `We add "Dear Senator …," for each office ${sign}`;
  if (recipients === "house") return `We add a greeting with the House member's title and last name, ${sign}`;
  return `We add a greeting with each office's title and last name (like "Dear Senator Durbin,") ${sign}`;
}

/** The optional end date: a date and time, in a time zone the organizer picks (their own by default). */
function EndField({ endsAt, endsTz, was }: { endsAt: string; endsTz: string; was: { endsAt: string; endsTz: string } }) {
  const [value, setValue] = useState(endsAt);
  const [tz, setTz] = useState(endsTz || DEFAULT_END_TZ);
  const [extra, setExtra] = useState<string | null>(endsTz && !END_TIME_ZONES.some((z) => z.id === endsTz) ? endsTz : null);
  const input = useRef<HTMLInputElement>(null);
  const [half, setHalf] = useState(false);
  // A new end time starts in the organizer's own zone (never moving one that's already set).
  useEffect(() => {
    if (endsTz || endsAt) return;
    const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!own || !validTimeZone(own)) return;
    if (!END_TIME_ZONES.some((z) => z.id === own)) setExtra(own);
    setTz(own);
  }, [endsTz, endsAt]);
  // "Save draft" skips the browser's checks, so a date with no time yet would save as no end date.
  useEffect(() => {
    const form = input.current?.form;
    if (!form) return;
    const check = (e: SubmitEvent) => {
      if (!input.current?.validity.badInput) return;
      e.preventDefault();
      setHalf(true);
      input.current.focus();
    };
    form.addEventListener("submit", check, { capture: true });
    return () => form.removeEventListener("submit", check, { capture: true });
  }, []);
  const utc = value ? zonedToUtc(value, tz) : null;
  const field = "min-h-[44px] max-w-full min-w-0 rounded-lg border border-field bg-paper px-2.5 py-2 text-base text-ink focus:border-ink";
  return (
    <div className="flex flex-col gap-1.5 border-t border-line pt-3">
      <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
        <label className="flex max-w-full min-w-0 flex-col gap-1 text-[15px]">
          <span>
            End date and time <span className="text-muted">(optional)</span>
          </span>
          <input
            ref={input}
            type="datetime-local"
            name="endsAt"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setHalf(false);
            }}
            aria-describedby="ends-help ends-when"
            aria-invalid={half || (Boolean(value) && !utc) || undefined}
            className={field}
          />
        </label>
        <label className="flex max-w-full min-w-0 flex-col gap-1 text-[15px]">
          <span>Time zone</span>
          <select name="endsTz" value={tz} onChange={(e) => setTz(e.target.value)} className={field}>
            {END_TIME_ZONES.map((z) => (
              <option key={z.id} value={z.id}>{z.label} time</option>
            ))}
            {extra && <option value={extra}>{extra.replace(/_/g, " ")}</option>}
          </select>
        </label>
        {value && (
          <button type="button" onClick={() => setValue("")} className="min-h-[44px] px-1 text-[15px] text-link underline">
            Remove end date
          </button>
        )}
      </div>
      <input type="hidden" name="endsWas" value={`${was.endsAt}|${was.endsTz}`} />
      <span id="ends-when" className="text-[14px] empty:hidden" role="status">
        {half ? (
          <span className="font-medium text-danger">Pick a time as well as a date, or clear the date.</span>
        ) : value && !utc ? (
          <span className="font-medium text-danger">That time doesn't exist there (the clocks skip it). Pick another time.</span>
        ) : utc ? (
          <span className="text-body">Closes {formatEnd(utc, tz)}</span>
        ) : null}
      </span>
      <span id="ends-help" className="text-[13px] text-muted">
        Useful before a vote or committee deadline. After this time, the page says the campaign has closed and stops taking letters.
      </span>
    </div>
  );
}
