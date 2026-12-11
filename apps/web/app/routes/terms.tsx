import { ProsePage } from "~/components/prose";
import { siteOrigin, siteSocialMeta } from "~/lib/og/meta";
import type { Route } from "./+types/terms";

export function meta({ matches }: Route.MetaArgs) {
  return [
    { title: "Terms of use · Democracy.io" },
    ...siteSocialMeta("home", { origin: siteOrigin(matches), path: "/terms", title: "Democracy.io terms of use", description: "The terms for using Democracy.io to write to Congress." }),
  ];
}

export default function Terms() {
  return (
    <ProsePage title="Terms of use" updated="December 10, 2026">
      <p>Democracy.io is a free, nonpartisan tool for writing to the U.S. Congress. By using it you agree to these terms.</p>
      <h2>Use it honestly</h2>
      <ul>
        <li>Send messages only in your own name, from your own address, about things you mean.</li>
        <li>Don't use Democracy.io to threaten, harass or impersonate anyone, or to send spam or scams.</li>
        <li>Don't automate sending. AI assistants can prepare messages, but every send needs you to confirm it.</li>
      </ul>
      <h2>Campaigns and public content</h2>
      <ul>
        <li>You're responsible for campaigns, letters and profile text you publish. You keep ownership, and you let us show it on Democracy.io.</li>
        <li>Published content is reviewed automatically against our content policy. It may be limited (kept out of Trending) or hidden. You can appeal a decision from the item's page.</li>
        <li>Anyone can report content that breaks the policy.</li>
      </ul>
      <h2 id="embedding">Embedding our forms</h2>
      <p>
        Anyone may put our write-to-Congress forms on their own site with the code from our <a href="/embed-code">embed page</a>. It's free. If you do:
      </p>
      <ul>
        <li>Keep the "Powered by Democracy.io" line under the form visible and unchanged. It tells your visitors who delivers their message and links to our privacy policy.</li>
        <li>Don't hide, cover or shrink the form, or place it so people could send a message without realizing it.</li>
        <li>Don't suggest that a message comes from your organization or that we endorse you. Messages go out in each sender's own name.</li>
      </ul>
      <p>We may stop serving embeds on sites that don't follow these terms.</p>
      <h2>Address suggestions</h2>
      <p>
        Street address suggestions are provided by HERE Technologies, whose data comes with{" "}
        <a href="https://legal.here.com/terms/general-content-supplier-terms-and-notices">its own supplier terms and notices</a>.
      </p>
      <h2>No guarantees</h2>
      <p>We deliver messages to each office's contact form, but offices sometimes change or break their forms, and we can't guarantee a response. The service is provided as is.</p>
      <h2>Changes</h2>
      <p>We may update these terms. The date above shows the latest version.</p>
    </ProsePage>
  );
}
