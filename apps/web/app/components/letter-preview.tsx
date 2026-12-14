// A campaign letter as supporters will send it (lib/letter.ts letterPreview): its paragraphs,
// then the signature we add, in placeholders and muted, under the letter's own closing.
export function LetterParagraphs({ text, tail, attached, tailClassName = "text-muted" }: { text: string; tail: string; attached: boolean; tailClassName?: string }) {
  const paragraphs = text ? text.split(/\n{2,}/) : [];
  const joinLast = attached && paragraphs.length > 0;
  return (
    <>
      {paragraphs.map((p, i) => (
        <p key={i} className="whitespace-pre-line">
          {p}
          {joinLast && i === paragraphs.length - 1 && (
            <>
              {"\n"}
              <span className={tailClassName}>{tail}</span>
            </>
          )}
        </p>
      ))}
      {tail && !joinLast && <p className={`whitespace-pre-line ${tailClassName}`}>{tail}</p>}
    </>
  );
}
