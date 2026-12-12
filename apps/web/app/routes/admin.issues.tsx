import { data, Form, useNavigation } from "react-router";
import type { Route } from "./+types/admin.issues";
import { AdminNav } from "~/components/admin-nav";
import { Page, buttonOutline, buttonPrimary, inputClass } from "~/components/site";
import { env } from "~/lib/config.server";
import { requireUser } from "~/lib/auth.server";
import { activeIssues, approveIssue, isAdmin, mergeIssue, rejectIssue, suggestedIssues } from "~/lib/issues.server";

export function meta() {
  return [{ title: "Suggested issues · Democracy.io admin" }, { name: "robots", content: "noindex" }];
}

async function requireAdmin(request: Request) {
  const user = await requireUser(env.DB, request);
  if (!isAdmin(user, env.ADMIN_EMAIL)) throw new Response("Not found", { status: 404 });
  return user;
}

export async function loader({ request }: Route.LoaderArgs) {
  await requireAdmin(request);
  const [suggested, active, areas] = await Promise.all([
    suggestedIssues(env.DB),
    activeIssues(env.DB),
    env.DB.prepare("SELECT id, name FROM issues WHERE kind = 'policy_area' ORDER BY name").all<{ id: string; name: string }>(),
  ]);
  return { suggested, active, areas: areas.results };
}

export async function action({ request }: Route.ActionArgs) {
  await requireAdmin(request);
  const form = await request.formData();
  const id = String(form.get("id") ?? "");
  const intent = String(form.get("intent") ?? "");
  try {
    if (intent === "approve") {
      await approveIssue(env.DB, id, { name: String(form.get("name") ?? "").trim() || undefined, areaId: String(form.get("areaId") ?? "") || undefined });
      return { ok: `Approved.`, id };
    }
    if (intent === "merge") {
      const into = String(form.get("into") ?? "");
      if (!into) return data({ error: "Pick an issue to merge into.", id }, { status: 400 });
      await mergeIssue(env.DB, id, into);
      return { ok: "Merged.", id };
    }
    if (intent === "reject") {
      await rejectIssue(env.DB, id);
      return { ok: "Rejected. Its messages count toward the policy area again.", id };
    }
  } catch (err) {
    return data({ error: (err as Error).message, id }, { status: 400 });
  }
  return data({ error: "Unknown action.", id }, { status: 400 });
}

export default function AdminIssues({ loaderData, actionData }: Route.ComponentProps) {
  const { suggested, active, areas } = loaderData;
  const nav = useNavigation();
  return (
    <Page>
      <main className="mx-auto max-w-[1180px] px-6 pt-10 pb-20">
        <div className="mb-4">
          <AdminNav />
        </div>
        <h1 className="font-display text-3xl font-bold">Suggested issues</h1>
        <p className="mt-2 max-w-2xl text-body">
          The AI names specific issues from recent messages. Approve one to give it a public topic page, merge duplicates
          into an approved issue, or reject it. Until then its messages count toward the policy area.
        </p>
        {actionData && "ok" in actionData && <p role="status" className="mt-4 rounded-lg bg-tint px-4 py-3 text-ink">{actionData.ok}</p>}
        {suggested.length === 0 ? (
          <p className="mt-8 text-lg text-body">Nothing waiting.</p>
        ) : (
          <ul className="mt-8 flex flex-col gap-4">
            {suggested.map((s) => (
              <li key={s.id} className="rounded-[14px] border border-line p-5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="font-display text-xl font-semibold">{s.name}</h2>
                  <span className="text-sm text-muted">
                    {s.area} · {s.people} {s.people === 1 ? "person" : "people"} · suggested {s.created_at.slice(0, 10)}
                  </span>
                </div>
                {actionData && "error" in actionData && actionData.id === s.id && (
                  <p role="alert" className="mt-2 text-[15px] text-danger">{actionData.error}</p>
                )}
                <div className="mt-4 grid gap-4 md:grid-cols-[2fr_1.4fr_auto]">
                  <Form method="post" className="flex flex-wrap items-end gap-2">
                    <input type="hidden" name="id" value={s.id} />
                    <label className="flex min-w-[200px] flex-1 flex-col gap-1 text-sm font-medium">
                      Name
                      <input name="name" defaultValue={s.name} maxLength={70} className={inputClass} />
                    </label>
                    <label className="flex flex-col gap-1 text-sm font-medium">
                      Policy area
                      <select name="areaId" defaultValue={s.area_id} className={inputClass}>
                        {areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                      </select>
                    </label>
                    <button name="intent" value="approve" className={buttonPrimary} disabled={nav.state !== "idle"}>Approve</button>
                  </Form>
                  <Form method="post" className="flex flex-wrap items-end gap-2">
                    <input type="hidden" name="id" value={s.id} />
                    <label className="flex min-w-[180px] flex-1 flex-col gap-1 text-sm font-medium">
                      Duplicate of
                      <select name="into" defaultValue="" className={inputClass}>
                        <option value="" disabled>Choose an approved issue</option>
                        {active.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.area})</option>)}
                      </select>
                    </label>
                    <button name="intent" value="merge" className={buttonOutline} disabled={nav.state !== "idle" || active.length === 0}>Merge</button>
                  </Form>
                  <Form method="post" className="flex items-end">
                    <input type="hidden" name="id" value={s.id} />
                    <button name="intent" value="reject" className={buttonOutline} disabled={nav.state !== "idle"}>Reject</button>
                  </Form>
                </div>
              </li>
            ))}
          </ul>
        )}
      </main>
    </Page>
  );
}
