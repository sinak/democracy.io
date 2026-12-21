import { waitUntil } from "cloudflare:workers";
import { committeeSeats, type CommitteeSeat, type RawCommittee, type RawMembership } from "./committees";
import { fetchDataset, getLegislatorData } from "./legislators.server";

const TTL_MS = 6 * 60 * 60 * 1000;
/** After a failure, pages go without committees this long before trying again. */
const RETRY_MS = 5 * 60 * 1000;

interface Files {
  committees: RawCommittee[];
  membership: RawMembership;
}

let files: { value: Files | null; until: number } | null = null;
let inflight: Promise<Files | null> | null = null;
let seats: { files: Files; index: unknown; value: Map<string, CommitteeSeat[]> } | null = null;

async function load(): Promise<Files | null> {
  if (files && Date.now() < files.until) return files.value;
  if (!inflight) {
    inflight = Promise.all([fetchDataset<RawCommittee[]>("committees-current.json"), fetchDataset<RawMembership>("committee-membership-current.json")])
      .then(([committees, membership]) => {
        files = { value: { committees, membership }, until: Date.now() + TTL_MS };
        return files.value;
      })
      .catch((err) => {
        console.error("Committee data failed", (err as Error).message);
        // Keep an older copy if there is one.
        files = { value: files?.value ?? null, until: Date.now() + RETRY_MS };
        return files.value;
      })
      .finally(() => (inflight = null));
    // See getLegislatorData: the request that started this may end first.
    waitUntil(inflight);
  }
  return inflight;
}

/** A member's committee seats, or none when they have none, the lists are out of date, or the data is unavailable. */
export async function committeesFor(bioguideId: string): Promise<CommitteeSeat[]> {
  const [{ index }, f] = await Promise.all([getLegislatorData(), load()]);
  if (!f) return [];
  if (seats?.files !== f || seats.index !== index) seats = { files: f, index, value: committeeSeats(f.committees, f.membership, index) };
  return seats.value.get(bioguideId) ?? [];
}
