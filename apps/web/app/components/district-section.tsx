import { listPlaces, type District } from "~/lib/district-map";
import { countyLabel } from "~/lib/legislator-page";

/** A small map of the member's district and its main cities, so people can tell it's theirs. */
export function DistrictSection({ title, who, district, onlySeat, state }: { title: string; who: string; district: District; onlySeat: boolean; state: string }) {
  const cities = listPlaces(district.places);
  const counties = listPlaces(district.counties);
  return (
    <section className="flex flex-col gap-3.5 border-t border-line pt-7" aria-labelledby="district-h">
      <h2 id="district-h" className="font-display text-[25px] leading-snug font-semibold text-ink sm:text-[27px]">
        {title}
      </h2>
      <img
        src={district.map}
        // The cities on it are listed below.
        alt={`Map of ${title.replace(/'s only House seat$/, "")}`}
        width={480}
        height={320}
        loading="lazy"
        decoding="async"
        className="h-auto w-full rounded-[6px] border border-line bg-sand"
      />
      {cities && (
        <p className="text-[16px] leading-relaxed text-body">
          <strong className="font-semibold text-ink">Main cities and towns:</strong> {cities}.
        </p>
      )}
      {counties && (
        <p className="text-[16px] leading-relaxed text-body">
          <strong className="font-semibold text-ink">{countyLabel(state, district.counties.length, district.allCounties)}:</strong> {counties}.
        </p>
      )}
      <p className="text-[14px] leading-relaxed text-muted">
        {onlySeat ? `${who} represents everyone here in the House. ` : "Near the edge? Enter your address in the form and we'll check which district you're in. "}
        Map and places from U.S. Census Bureau data.
      </p>
    </section>
  );
}
