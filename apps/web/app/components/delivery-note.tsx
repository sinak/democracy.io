import { NOT_SENT, awaitingCall, notSentStatus, unconfirmedCall } from "~/lib/message-copy";

interface Office {
  phone?: string | null;
  contactUrl?: string | null;
}

export function DeliveryNote({ status, office }: { status: string; office?: Office }) {
  if (status === "submitted_unconfirmed" || status === "awaiting_result" || status === "no_record") {
    const { text, number, after } = status === "submitted_unconfirmed"
      ? { ...unconfirmedCall(office?.phone), after: "" } : awaitingCall(office?.phone, status === "awaiting_result");
    return <p className="w-full text-sm text-body">{text} <a href={`tel:${office?.phone || "202-224-3121"}`}>{number}</a>.{after && ` ${after}`}</p>;
  }
  if (!notSentStatus(status)) return null;
  return <p className="w-full text-sm text-body">{NOT_SENT[status].note} <OfficeFallback office={office} /></p>;
}

export function OfficeFallback({ office }: { office?: Office }) {
  if (!office || (!office.contactUrl && !office.phone)) return null;
  return (
    <>
      {office.contactUrl && (
        <>
          Use the office's <a href={office.contactUrl} target="_blank" rel="noopener noreferrer">own contact form</a>
        </>
      )}
      {office.contactUrl && office.phone ? " or call " : office.phone ? "Call " : ""}
      {office.phone && <a href={`tel:${office.phone}`}>{office.phone}</a>}
      .
    </>
  );
}
