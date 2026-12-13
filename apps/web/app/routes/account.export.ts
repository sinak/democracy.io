import type { Route } from "./+types/account.export";
import { env } from "~/lib/config.server";
import { requireUser } from "~/lib/auth.server";
import { heldStatusSql } from "~/lib/held-letters.server";

// Everything tied to the account, as JSON. Messages include what was sent.
export async function loader({ request }: Route.LoaderArgs) {
  const user = await requireUser(env.DB, request);
  const q = (sql: string) => env.DB.prepare(sql).bind(user.id).all().then((r) => r.results);
  const [account, profile, saved, facts, messages, campaigns, following, feedback] = await Promise.all([
    q("SELECT id, email, created_at, last_sign_in_at FROM users WHERE id = ?"),
    q("SELECT handle, display_name, bio, visibility, show_topics, show_campaigns, show_letters FROM profiles WHERE user_id = ?"),
    q("SELECT name_prefix, first_name, last_name, phone, updated_at FROM saved_details WHERE user_id = ?"),
    q("SELECT text, created_at FROM about_facts WHERE user_id = ?"),
    // A letter waiting for a broken form shows as 'held' (and one the sender stopped as 'cancelled').
    q(`SELECT submitted_at, recipient_name, topic, subject, message_body, state_abbreviation, district, ${heldStatusSql("m.")} AS delivery_status, is_public, public_signature
       FROM message_submissions m WHERE user_id = ? ORDER BY submitted_at`),
    q(`SELECT c.slug, c.title, c.summary, c.body_markdown, c.status, c.created_at,
         (SELECT json_group_array(json_object('version', v.version_number, 'subject', v.subject, 'letter', v.letter_text, 'created_at', v.created_at))
          FROM campaign_letter_versions v WHERE v.campaign_id = c.id) AS versions
       FROM campaigns c WHERE c.organizer_user_id = ?`),
    env.DB.prepare(
      `SELECT c.slug, c.title, f.created_at FROM campaign_followers f JOIN campaigns c ON c.id = f.campaign_id WHERE lower(f.email) = lower(?)`,
    )
      .bind(user.email)
      .all()
      .then((r) => r.results),
    q("SELECT created_at, kind, message, page, reply_email, browser, context AS details FROM feedback WHERE user_id = ? ORDER BY created_at"),
  ]);
  const body = JSON.stringify({ exported_at: new Date().toISOString(), account: account[0], profile: profile[0], saved_details: saved[0] ?? null, about_facts: facts, messages, campaigns, campaign_updates_subscribed: following, feedback }, null, 2);
  return new Response(body, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="democracy-io-export-${new Date().toISOString().slice(0, 10)}.json"`,
      "Cache-Control": "no-store",
    },
  });
}
