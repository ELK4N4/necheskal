import { describe, expect, it } from "vitest";
import { compareProposalToDatabase } from "../domain/compareProposalToDatabase";
import type { Property } from "../domain/property.schema";
import { evaluateProposalAgainstRequirements } from "../domain/evaluateProposalAgainstRequirements";
import type { UnverifiedProposalClaim } from "../domain/proposal.schema";
import { RequirementsExtractionSchema } from "../domain/requirement.schema";
import { z } from "zod";
import {
  buildRecommendationSummary,
  buildRecommendationWeaknesses,
  deriveAnalysisRecommendationLabel,
  isRecommendationConsistent,
} from "./analysisPipeline";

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
  it("builds weaknesses from comparison facts instead of trusting the model list", () => {
    const facts = factsWithAccessibilityMissing();
    const weaknesses = buildRecommendationWeaknesses(facts, []);

    expect(weaknesses).toEqual([{
      text: "נגישות — חסר בהצעה",
      evidence: "נגישות — חסר בהצעה",
    }]);
  });

  it("includes every missing database field in the generated weaknesses", () => {
    const facts = {
      ...factsWithAccessibilityMissing(),
      databaseComparisons: compareProposalToDatabase(property, []),
    };

    expect(buildRecommendationWeaknesses(facts, []).map((item) => item.text)).toEqual([
      "עיר — חסר בהצעה",
      "מחיר — חסר בהצעה",
      "מספר חדרים — חסר בהצעה",
      "שטח — חסר בהצעה",
      "קומה — חסר בהצעה",
      "מעלית — חסר בהצעה",
      "חניה — חסר בהצעה",
      "ממ״ד — חסר בהצעה",
      "נגישות — חסר בהצעה",
    ]);
  });

  it("does not fail because a model summary omits exact field labels", () => {
    const facts = factsWithAccessibilityMissing();

    expect(isRecommendationConsistent({
      label: "נדרש בירור",
      summary: "יש פרטים חסרים שצריך לבדוק לפני אישור ההצעה.",
      strengths: [],
      weaknesses: [],
    }, facts, [])).toBe(false);
  });

  it("builds an actionable deterministic summary for missing database fields", () => {
    const facts = factsWithAccessibilityMissing();

    expect(buildRecommendationSummary(
      "נדרש בירור",
      facts.databaseComparisons,
      facts.requirementComparisons,
      facts.unparsedRequests.length,
      facts.unverifiedClaims.length,
      facts.unverifiedClaims,
    )).toContain("נגישות");
  });

  it("routes a broker-explained mandatory mismatch to clarification", () => {
    const facts = {
      ...factsWithAccessibilityMissing(),
      databaseComparisons: factsWithAccessibilityMissing().databaseComparisons.map((item) =>
        item.field === "city"
          ? { ...item, proposalValue: "רמת גן", databaseValue: "פתח תקווה", status: "mismatch" as const }
          : item
      ),
      requirementComparisons: [{
        field: "city",
        operator: "eq" as const,
        requestedValue: "פתח תקווה",
        proposalValue: "רמת גן",
        importance: "must" as const,
        status: "mismatch" as const,
        proposalQuote: "ברמת גן",
        requestQuote: "בפתח תקווה",
      }],
      unverifiedClaims: [{
        field: "city",
        claim: "הנכס סמוך לפתח תקווה",
        quote: "הנכס נמצא על גבול פתח תקווה",
      }],
    };
    const activeIssues = buildRecommendationWeaknesses(facts, []).map((item) => item.text);

    expect(deriveAnalysisRecommendationLabel(facts, activeIssues)).toBe("נדרש בירור");
  });

  it("rejects when another mismatch remains unexplained", () => {
    const facts = {
      ...factsWithAccessibilityMissing(),
      databaseComparisons: factsWithAccessibilityMissing().databaseComparisons.map((item) =>
        item.field === "city"
          ? { ...item, proposalValue: "רמת גן", databaseValue: "פתח תקווה", status: "mismatch" as const }
          : item
      ).map((item) =>
        item.field === "price"
          ? { ...item, proposalValue: 2_000_000, databaseValue: 2_500_000, status: "mismatch" as const }
          : item
      ),
      requirementComparisons: [],
      unverifiedClaims: [{
        field: "city",
        claim: "הנכס סמוך לפתח תקווה",
        quote: "הנכס נמצא על גבול פתח תקווה",
      }],
    };
    const activeIssues = buildRecommendationWeaknesses(facts, []).map((item) => item.text);

    expect(deriveAnalysisRecommendationLabel(facts, activeIssues)).toBe("לא לאשר");
  });

  it("does not accept approval while any database field is missing", () => {
    const facts = factsWithAccessibilityMissing();

    expect(isRecommendationConsistent({
      label: "מוכן לאישור",
      summary: "ההצעה תואמת למאגר ללא פערים.",
      strengths: [],
      weaknesses: [],
    }, facts, [])).toBe(false);

    expect(isRecommendationConsistent({
      label: "לא לאשר",
      summary: "הנגישות חסרה בהצעה ולכן אין לאשר.",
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

  it("accepts a model decision to clarify a broker explanation without turning it into a fact", () => {
    const facts = {
      ...factsWithAccessibilityMissing(),
      requirementComparisons: [{
        field: "parking",
        operator: "eq" as const,
        requestedValue: true,
        proposalValue: false,
        importance: "must" as const,
        status: "mismatch" as const,
        proposalQuote: "אין חניה",
        requestQuote: "חניה היא חובה",
        brokerExplanation: "המתווך טוען שקיימת חניה בבניין סמוך",
      }],
    };

    expect(isRecommendationConsistent({
      label: "נדרש בירור",
      summary: "המתווך מסביר שהחניה נמצאת בבניין סמוך; צריך לבדוק אם היא שייכת לדירה.",
      strengths: [],
      weaknesses: [{ text: "החניה אינה חלק מהדירה לפי ההצעה.", evidence: "אין חניה" }],
    }, facts, [])).toBe(true);

    expect(isRecommendationConsistent({
      label: "מוכן לאישור",
      summary: "הכול תואם.",
      strengths: [],
      weaknesses: [],
    }, facts, [])).toBe(false);
  });
});
