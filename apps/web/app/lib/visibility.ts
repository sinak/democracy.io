// Profile visibility choices, shown at sign-up and in account settings.
export const VISIBILITY_OPTIONS = [
  { value: "private", title: "Private", body: "Nobody else sees anything. Your messages and campaigns stay between you and the offices." },
  {
    value: "selective",
    title: "Public with what I choose",
    body: "A profile page shows only what you pick: topics you write about, campaigns you started, letters you marked public.",
  },
  { value: "public", title: "Fully public", body: "A profile page shows your name, topics, campaigns and public letters. Never your address, email or phone." },
] as const;
