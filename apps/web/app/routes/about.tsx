import { Link } from "react-router";
import { Page, SITE_URL } from "~/components/site";
import { LINKEDIN_URL, WAVEFORM_URL } from "~/components/from-sina";
import { siteOrigin, siteSocialMeta } from "~/lib/og/meta";
import type { Route } from "./+types/about";

export function meta({ matches }: Route.MetaArgs) {
  const description = "Who built Democracy.io, how it started at EFF, and how your message reaches your members of Congress.";
  return [
    { title: "About · Democracy.io" },
    { name: "description", content: description },
    { tagName: "link", rel: "canonical", href: `${SITE_URL}/about` },
    ...siteSocialMeta("about", { origin: siteOrigin(matches), path: "/about", title: "About Democracy.io", description }),
  ];
}

export default function About() {
  return (
    <Page>
      <main className="mx-auto max-w-[720px] px-6 pt-12 pb-20">
        <h1 className="font-display text-4xl font-bold">About Democracy.io</h1>
        <div className="mt-8 flex flex-col gap-4 text-[17px] leading-relaxed text-body [&_h2]:mt-6 [&_h2]:font-display [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:text-ink">
          <p className="text-lg text-ink">
            Hi, I'm <a href={LINKEDIN_URL}>Sina Khanifar</a>. I built Democracy.io while I was working at EFF, and I run it as a side project
            today. It's a simple way to write to your senators and representative at once, without hunting down three different
            contact forms.
          </p>

          <h2>How it started</h2>
          <p>
            At the <a href="https://www.eff.org/">Electronic Frontier Foundation (EFF)</a>, I helped lead the work on{" "}
            <a href="https://github.com/unitedstates/contact-congress">contact-congress</a>, an open project that maps every
            congressional office's contact form so software can fill it in on your behalf. Most offices don't take email from the
            public, only their own web forms, so this was the piece that made a site like this possible.
          </p>

          <h2>How your message gets delivered</h2>
          <p>
            When you hit send, Democracy.io hands most messages to{" "}
            <a href="https://actionnetwork.org/">Action Network</a>'s hosted version of{" "}
            <a href="https://github.com/EFForg/phantom-of-the-capitol">Phantom of the Capitol</a>, the open-source tool that grew
            out of that EFF work. It fills in each office's official form for you, and uses Congress's APIs where an office
            offers one. For Senate offices Phantom can't reach, our own sender may fill in the official form instead. Either
            way, your message lands in the same inbox it would if you'd gone to each website yourself.
          </p>
          <p>
            If an office asks for a CAPTCHA, we'll show it to you when we can so you can finish sending.
            If your message can't be delivered, we'll tell you and help you reach the office yourself.
          </p>

          <h2>What it isn't</h2>
          <p>
            Democracy.io doesn't take sides. It's for anyone who wants their members of Congress to hear from them, whatever they
            want to say. We never sell your information or add you to a mailing list; the <Link to="/privacy">privacy policy</Link>{" "}
            has the details.
          </p>

          <h2>Open source</h2>
          <p>
            The code is on <a href="https://github.com/sinak/democracy.io">GitHub</a>. If something breaks or you have an idea,{" "}
            <Link to="/feedback">tell me</Link>. I read everything that comes in.
          </p>

          <p>
            When I'm not working on Democracy.io, I'm CEO at <a href={WAVEFORM_URL}>Waveform</a>.
          </p>
          {/* Room for an optional "help keep Democracy.io running" note, once Sina decides on one. */}
        </div>
      </main>
    </Page>
  );
}
