import type { Route } from "./+types/home";

export function meta({}: Route.MetaArgs) {
  return [
    { title: "democracy.io: write to Congress" },
    { name: "description", content: "Write to your representative and senators in two minutes. Free, nonpartisan, no mailing lists." },
  ];
}

// Placeholder until M1 ports the address → legislators → write → send flow.
export default function Home() {
  return (
    <main className="mx-auto max-w-2xl p-8 font-sans">
      <h1 className="text-4xl font-bold">democracy.io</h1>
      <p className="mt-4 text-lg">The new site is being built. Nothing here sends messages yet.</p>
    </main>
  );
}
