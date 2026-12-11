import { data, redirect, useNavigation } from "react-router";
import type { Route } from "./+types/campaigns-new";
import { Page } from "~/components/site";
import { CampaignForm, EMPTY_CAMPAIGN } from "~/components/campaign-form";
import { env } from "~/lib/config.server";
import { requireUser } from "~/lib/auth.server";
import {
  campaignsCreatedToday,
  campaignModerationTextFor,
  createCampaign,
  getCampaignById,
  inputToFormValues,
  issueOptions,
  LIMITS,
  parseCampaignForm,
  setStatus,
  validateCampaign,
} from "~/lib/campaigns.server";
import { llmFromEnv, moderate } from "~/lib/moderation.server";
import { siteOrigin, siteSocialMeta } from "~/lib/og/meta";

export function meta({ matches }: Route.MetaArgs) {
  return [
    { title: "Start a campaign · Democracy.io" },
    ...siteSocialMeta("campaigns", { origin: siteOrigin(matches), path: "/campaigns/new", title: "Start a campaign on Democracy.io", description: "Write a letter others can send to their own members of Congress, with your story or theirs." }),
  ];
}

export async function loader({ request }: Route.LoaderArgs) {
  await requireUser(env.DB, request);
  const issues = await issueOptions(env.DB);
  const topic = new URL(request.url).searchParams.get("topic");
  const preset = topic ? issues.find((i) => i.id === topic)?.id : undefined;
  return { issues, preset };
}

export async function action({ request }: Route.ActionArgs) {
  const user = await requireUser(env.DB, request);
  const form = await request.formData();
  const input = parseCampaignForm(form);
  const publishing = form.get("intent") === "publish";
  const errors = validateCampaign(input, { publishing });
  if (await campaignsCreatedToday(env.DB, user.id) >= LIMITS.campaignsPerDay) errors.push("You've started several campaigns today. Please try again tomorrow.");
  if (errors.length) return data({ errors, values: inputToFormValues(input) }, { status: 400 });
  const { id, slug } = await createCampaign(env.DB, user, input);
  if (publishing) {
    const c = (await getCampaignById(env.DB, id))!;
    await setStatus(env.DB, c, "published");
    await moderate(env.DB, llmFromEnv(env), { type: "campaign", id, text: await campaignModerationTextFor(env.DB, id) }, "publish");
    throw redirect(`/c/${slug}?published=1`);
  }
  throw redirect(`/c/${slug}/edit?saved=1`);
}

export default function NewCampaign({ loaderData, actionData }: Route.ComponentProps) {
  const nav = useNavigation();
  return (
    <Page>
      <main className="mx-auto max-w-[1180px] px-6 pt-9 pb-18">
        <h1 className="font-display text-[clamp(2rem,4.5vw,2.5rem)] leading-tight font-bold">Start a campaign</h1>
        <p className="mt-2.5 mb-8 max-w-2xl text-[17px] leading-relaxed text-body">
          Write the letter once. Everyone who joins sends it to their own legislators, and can add their own story.
        </p>
        <CampaignForm values={actionData?.values ?? { ...EMPTY_CAMPAIGN, issueId: loaderData.preset ?? EMPTY_CAMPAIGN.issueId }} issues={loaderData.issues} errors={actionData?.errors} busy={nav.state === "submitting"} mode="create" />
      </main>
    </Page>
  );
}
