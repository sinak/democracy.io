import type { ReactNode } from "react";
import { Page } from "./site";

export function ProsePage({ title, updated, children }: { title: string; updated: string; children: ReactNode }) {
  return (
    <Page>
      <main className="mx-auto max-w-[720px] px-6 pt-12 pb-20">
        <h1 className="font-display text-4xl font-bold">{title}</h1>
        <p className="mt-2 text-sm text-muted">Last updated {updated}</p>
        <div className="mt-8 flex flex-col gap-4 text-[17px] leading-relaxed text-body [&_h2]:mt-6 [&_h2]:font-display [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:text-ink [&_li]:ml-5 [&_ul]:list-disc [&_ul]:space-y-1.5">
          {children}
        </div>
      </main>
    </Page>
  );
}
