import { Link } from "react-router";

export const LINKEDIN_URL = "https://www.linkedin.com/in/sinakhanifar/";
export const WAVEFORM_URL = "https://www.waveform.com/?utm_source=democracy.io&utm_medium=referral";

/** A short, personal note about the site, shown below the next-step buttons after a message goes out. */
export function NoteFromSina() {
  return (
    <section className="flex gap-4 rounded-xl border border-line p-6" aria-labelledby="note-h">
      <span aria-hidden="true" className="flex size-11 shrink-0 items-center justify-center rounded-full bg-tint font-display text-lg font-bold text-link">
        S
      </span>
      <div className="flex flex-col gap-2 text-[15px] leading-relaxed text-body">
        <h2 id="note-h" className="font-display text-xl font-semibold text-ink">
          About Democracy.io
        </h2>
        <p>
          Thanks for writing to Congress. I'm Sina: I built Democracy.io while I was working at EFF, and I run it as a side
          project today.
        </p>
        <p>
          When I'm not working on this, I'm CEO at <a href={WAVEFORM_URL}>Waveform</a>. And if you're curious how your message gets
          delivered, there's more on the <Link to="/about">About page</Link>.
        </p>
        <p className="text-ink">Sina</p>
      </div>
    </section>
  );
}
