import { data, Form, redirect } from "react-router";
import type { Route } from "./+types/welcome";
import { ErrorList, Page, buttonPrimary } from "~/components/site";
import { env } from "~/lib/config.server";
import { requireUser, safeRedirect } from "~/lib/auth.server";
import { VISIBILITY_OPTIONS } from "~/lib/visibility";

export function meta() {
  return [{ title: "Choose who sees your profile · democracy.io" }, { name: "robots", content: "noindex" }];
}

export async function loader({ request }: Route.LoaderArgs) {
  await requireUser(env.DB, request);
  return { next: safeRedirect(new URL(request.url).searchParams.get("next")) };
}

export async function action({ request }: Route.ActionArgs) {
  const user = await requireUser(env.DB, request);
  const form = await request.formData();
  const v = String(form.get("visibility") ?? "");
  if (!["private", "selective", "public"].includes(v)) {
    return data({ errors: ["Choose one of the three options. You can change it any time."] }, { status: 400 });
  }
  await env.DB.prepare("UPDATE profiles SET visibility = ?, updated_at = ? WHERE user_id = ?").bind(v, new Date().toISOString(), user.id).run();
  throw redirect(safeRedirect(String(form.get("next") ?? "")));
}


export default function Welcome({ loaderData, actionData }: Route.ComponentProps) {
  return (
    <Page>
      <main className="mx-auto flex max-w-[640px] flex-col gap-6 px-6 pt-14 pb-20">
        <div>
          <h1 className="font-display text-4xl font-bold">You're signed in. One question.</h1>
          <p className="mt-3 text-lg text-body">Who can see your democracy.io profile? You can change this any time in your account.</p>
        </div>
        <Form method="post" className="flex flex-col gap-4">
          <input type="hidden" name="next" value={loaderData.next} />
          <ErrorList errors={actionData?.errors} />
          <fieldset className="flex flex-col gap-3">
            <legend className="sr-only">Profile visibility</legend>
            {VISIBILITY_OPTIONS.map((o) => (
              <label key={o.value} className="flex cursor-pointer gap-3 rounded-xl border border-line p-4 has-[:checked]:border-ink has-[:checked]:bg-sand">
                <input type="radio" name="visibility" value={o.value} required className="mt-1 size-4 accent-[#D23C17]" />
                <span>
                  <span className="block font-semibold">{o.title}</span>
                  <span className="block text-[15px] text-body">{o.body}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <button className={buttonPrimary + " self-start"}>Continue</button>
        </Form>
      </main>
    </Page>
  );
}
