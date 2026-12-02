import { describe, expect, it } from "vitest";
import { compareProposalToDatabase } from "../domain/compareProposalToDatabase";
import type { Property } from "../domain/property.schema";
import { evaluateProposalAgainstRequirements } from "../domain/evaluateProposalAgainstRequirements";
import type { UnverifiedProposalClaim } from "../domain/proposal.schema";
import { RequirementsExtractionSchema } from "../domain/requirement.schema";
import { z } from "zod";
import { isRecommendationConsistent } from "./analysisPipeline";

const property: Property = {
  propertyId: "DEMO-001",
  city: "רמת גן",
  price: 2_000_000,
  rooms: 4,
  areaSqm: 100,
  floor: 2,
  elevator: true,
  parking: true,
  safeRoom: true,
  accessibility: true,
};

function factsWithAccessibilityMissing() {
  return {
    databaseComparisons: compareProposalToDatabase(property, [
      { field: "city", value: "רמת גן", quote: "רמת גן" },
      { field: "price", value: 2_000_000, quote: "2,000,000" },
      { field: "rooms", value: 4, quote: "4 חדרים" },
      { field: "areaSqm", value: 100, quote: "100 מ״ר" },
      { field: "floor", value: 2, quote: "קומה 2" },
      { field: "elevator", value: true, quote: "יש מעלית" },
      { field: "parking", value: true, quote: "יש חניה" },
      { field: "safeRoom", value: true, quote: "יש ממ״ד" },
    ]),
    requirementComparisons: evaluateProposalAgainstRequirements([], []),
    unparsedRequests: [] as z.infer<typeof RequirementsExtractionSchema>["unparsedRequests"],
    unverifiedClaims: [] as UnverifiedProposalClaim[],
  };
}

describe("recommendation consistency", () => {
  it("does not accept approval while any database field is missing", () => {
    const facts = factsWithAccessibilityMissing();

    expect(isRecommendationConsistent({
      label: "מוכן לאישור",
      summary: "ההצעה תואמת למאגר ללא פערים.",
      strengths: [],
      weaknesses: [],
    }, facts, [])).toBe(false);

    expect(isRecommendationConsistent({
      label: "נדרש בירור",
      summary: "נגישות חסרה בהצעה וצריך לברר אותה.",
      strengths: [],
      weaknesses: [],
    }, facts, [])).toBe(true);
  });

  it("allows approval if a manager note matches and resolves the outstanding finding", () => {
    const facts = factsWithAccessibilityMissing();

    expect(isRecommendationConsistent({
      label: "מוכן לאישור",
      summary: "הפער בנגישות נבדק וטופל לפי הערת המנהל; ניתן לאשר.",
      strengths: [],
      weaknesses: [],
    }, facts, [{
      finding: "נגישות — חסר בהצעת המתווך; במאגר מצוין: כן.",
      note: "נבדק ואושר מול המתווך.",
    }])).toBe(true);
  });
});
