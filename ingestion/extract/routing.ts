// Where a body's members go, decided by body_categories.code (never guessed
// from page content). See member-extraction-plan.md §19.
export type MemberRoute = "seat" | "membership";

/** null = members are out of scope for this category. */
export function memberRoute(categoryCode: string): MemberRoute | null {
  switch (categoryCode) {
    case "official_elected":
    case "chief_executive":
      return "seat";
    case "advisory":
    case "official_appointed":
      return "membership";
    default:
      return null; // department, agency, party_committee, affinity, interest_group
  }
}
