import { z } from "zod";
import type { Property } from "../domain/property.schema";
import { ProposalExtractionResponseSchema, ProposalExtractionSchema, normalizeProposalExtraction, type UnverifiedProposalClaim } from "../domain/proposal.schema";
import {
  REQUIREMENT_FIELD_GUIDANCE,
  RequirementsExtractionResponseSchema,
  RequirementsExtractionSchema,
  normalizeRequirementsExtraction,
} from "../domain/requirement.schema";
import { compareProposalToDatabase, getPropertyById } from "../domain/compareProposalToDatabase";
import { evaluateProposalAgainstRequirements } from "../domain/evaluateProposalAgainstRequirements";
import type { RequirementComparison } from "../domain/evaluateProposalAgainstRequirements";
import type { DatabaseComparison } from "../domain/compareProposalToDatabase";
import {
  RecommendationSchema,
  type ValidatedRecommendation,
} from "../domain/recommendation.schema";
import { screenProposal } from "../domain/screenProposal";
import { requestStructured, type StructuredGeminiClient } from "./geminiClient";

export type AnalysisStage = "screening" | "extraction" | "lookup" | "comparison" | "recommendation";
export type ManagerReviewNote = { finding: string; note: string };
export type AnalysisReport = {
  property: Property;
  proposal: Omit<z.infer<typeof ProposalExtractionSchema>, "propertyId"> & { propertyId: string };
  unverifiedClaims: UnverifiedProposalClaim[];
  requirements: z.infer<typeof RequirementsExtractionSchema>;
  databaseComparisons: ReturnType<typeof compareProposalToDatabase>;
  requirementComparisons: ReturnType<typeof evaluateProposalAgainstRequirements>;
  recommendation: ValidatedRecommendation;
};

export async function runAnalysis(
  client: StructuredGeminiClient,
  model: string,
  properties: Property[],
  clientRequest: string,
  proposalText: string,
  onStage: (stage: AnalysisStage) => void,
  managerNotes: ManagerReviewNote[] = [],
): Promise<AnalysisReport> {
  onStage("screening");
  const screen = screenProposal(proposalText);
  if (screen.status !== "ok") throw new Error(screen.status);

  onStage("lookup");
  const property = getPropertyById(properties, screen.propertyId);
  if (!property) throw new Error("property_not_found");

  onStage("extraction");
  const proposal = await requestStructured(
    client, model,
     `נתח הצעת נדל״ן אחת בלבד והחזר JSON. צטט מילה במילה מתוך הטקסט. החזר propertyId, ציטוט מזהה, fields עבור שדות המאגר שנאמרו במפורש בלבד: propertyId, city, price, rooms, areaSqm, floor, elevator, parking, safeRoom, accessibility. בשדות מספריים price, rooms, areaSqm ו-floor, החזר value כמספר JSON בלבד ללא יחידות, מפרידי אלפים, מטבע או טקסט; לדוגמה, עבור "96 מ״ר" החזר value: 96, ועבור "3.5 חדרים" החזר value: 3.5. השאר quote כציטוט מדויק ורציף מההצעה. בשדות בוליאניים החזר true או false רק כאשר הטקסט קובע זאת במפורש, אחרת null וציטוט ריק. אל תמציא או תסיק נתונים.

   בנוסף, חלץ ל-unverifiedClaims רק טענות עובדתיות מפורשות על הנכס או הסברים עובדתיים לפער מול בקשת הלקוח, כאשר אין שדה במאגר שמאפשר לבדוק אותן. טענה עובדתית היא אמירה שאפשר עקרונית לבדוק כנכונה או כלא נכונה, כגון שנת בנייה, זהות קבלן, מצב שיפוץ, מרחק או סיבת מחיר. אל תכלול ניסוחי שכנוע, המלצות, קריאות לפעולה, הערכות ערך או דחיפות שאינן מציגות עובדה ניתנת לבדיקה, כגון "מומלץ לקבוע ביקור בהקדם", "הזדמנות מצוינת" או "כדאי לראות". אל תסמן ניסוח כזה כשקר או כלא מאומת; הוא אינו נתון לבדיקת ההצעה. אם ניסוח שכנוע כולל גם עובדה מפורשת, חלץ רק את העובדה. לכל פריט החזר claim, quote ו-field: שם שדה קנוני אחד מתוך רשימת השדות אם הטענה מסבירה פער מסוים; אם אין קשר ברור לשדה מסוים, החזר field:null. אל תסיק קשר ממילים כלליות בלבד. quote חייב להיות ציטוט מדויק. אל תמציא או תסיק עובדות. אם אין טענות עובדתיות כאלה, החזר מערך ריק. החזר את כל המפתחות, כולל unverifiedClaims.`,
    proposalText, ProposalExtractionResponseSchema, "proposal_extraction",
  );
  const normalizedProposal = normalizeProposalExtraction(proposal);
  if (normalizedProposal.propertyId !== screen.propertyId) throw new Error("invalid_property_id");
  normalizedProposal.propertyIdQuote = screen.propertyIdQuote;

  const requirements = await requestStructured(
    client, model,
    `חלץ את כל דרישות הלקוח שאפשר לבדוק. השתמש בשמות השדות הקנוניים הבאים בלבד: ${REQUIREMENT_FIELD_GUIDANCE}. למחיר או לתקציב השתמש תמיד ב-price; למספר חדרים השתמש ב-rooms. ברירת המחדל היא must. השתמש ב-preference רק כשהלקוח אמר במפורש שזו העדפה. ציטוט evidenceQuote חייב להיות מדויק ורציף. אל תמציא דרישות.

אם בקשת הלקוח מתייחסת לפרט שלא מופיע בשדות המאגר, הוסף אותה ל-unparsedRequests עם ציטוט מדויק והסבר בעברית פשוטה. הסבר שהמידע אינו מופיע במאגר ולכן אי אפשר לבדוק את הבקשה, וציין מה צריך לברר. אל תשתמש במונחים טכניים כמו "שדות קנוניים" בהסבר שמוצג למנהל. אל תנחש פרטים שאינם מופיעים בבקשה. החזר אובייקט JSON עם requirements (מערך) ו-unparsedRequests (מערך), גם אם הם ריקים.`,
    clientRequest, RequirementsExtractionResponseSchema, "client_requirements",
  );
  const validatedRequirements = normalizeRequirementsExtraction(requirements);
  const relevantManagerNotes = managerNotes.filter((item) =>
    item.finding.trim() && item.note.trim()
  );

  onStage("comparison");
  const databaseComparisons = compareProposalToDatabase(property, normalizedProposal.fields);
  const requirementComparisons = evaluateProposalAgainstRequirements(normalizedProposal.fields, validatedRequirements.requirements);

  onStage("recommendation");
  const recommendationPrompt =
      `נסח את כל הטקסטים בעברית בלבד, כולל summary, strengths[].text, strengths[].evidence, weaknesses[].text ו-weaknesses[].evidence. שמור ציטוטי ראיות מדויקים כפי שהופיעו במקור. התווית והסיכום הם שני חלקים של אותה המלצה וחייבים להתאים זה לזה. כל פריט ב-unverifiedClaims הוא טענה עובדתית מפורשת של המתווך שאינה ניתנת לאימות מול המאגר; אל תוסיף טענות אחרות לרשימת הממצאים. התעלם מניסוחי שכנוע, המלצות, קריאות לפעולה, הערכות ערך ודחיפות שאינן טוענות עובדה ניתנת לבדיקה, ואל תציג אותן כחולשה, כמידע לא מאומת או כסיבה לבירור. מותר להציג ניסוח שכנועי רק כציטוט בהקשר של ממצא עובדתי אחר, אם הוא נחוץ להבנתו. managerNotesForIssueReviewOnly משפיעות רק על weaknesses, על נקודות לבדיקה ועל השורה התחתונה; אין להשתמש בהן ליצירה, שינוי או הסרה של strengths.
databaseComparisons ו-requirementComparisons הם נתוני הטבלאות שחושבו בקוד. הצג אותם כפי שהם, ואל תשתמש בהערות מנהל כדי לשנות או לפרש מחדש ערך או סטטוס בטבלה.
הערות managerNotesForIssueReviewOnly נועדו אך ורק לבחינת weaknesses ולשורה התחתונה (summary ו-label). עבור כל פריט ב-existingIssueItems, בדוק אם הערה רלוונטית מבהירה את הפער, משנה את משמעותו או מצביעה שהוא טופל. אם היא מראה באופן מספק שהנקודה טופלה, אל תציג אותה כפער פתוח. אם היא מחדדת אך לא פותרת, נסח את הפער המדויק שנותר; אם אין די מידע, ציין מה צריך לברר. הערת מנהל אינה עובדה או ראיה חדשה — אל תמציא תמיכה שאינה קיימת בהצעה או במאגר.
ההחלטה היא שלך, ולא נגזרת אוטומטית מסטטוסי ההשוואה. בחן את תוכן ההצעה וההסברים העובדתיים של המתווך. הסבר רלוונטי עשוי לשנות את משמעות הפער: למשל, אם הוא מסביר למה נתון נראה שונה, ייתכן שנכון לבחור "נדרש בירור" במקום "לא לאשר". אל תסמן הסבר כמאומת רק מפני שהמתווך אמר אותו. בחר "לא לאשר" כשיש סתירה מהותית או דרישת חובה שלא קוימה ואין הסבר שמצדיק העברת ההחלטה לבירור; בחר "נדרש בירור" כשיש הסבר שצריך לבדוק, מידע לא מאומת או פער פתוח; "מוכן לאישור" רק כשאין פערים פתוחים, טענות לא מאומתות או שאלות פתוחות.
נסח המלצה פנימית מתוך הממצאים בלבד, בלי להוסיף עובדות או להעריך אם טענת מתווך נכונה או משכנעת. הערות מנהל אינן משפיעות על נקודות החוזקה.
הערת מנהל רלוונטית היא ההכרעה הסופית לגבי הפער המתאים לה. אם היא קובעת שהנקודה אינה פער, או שהפער טופל, אל תכלול את הנקודה ב-weaknesses ואל תציג אותה ב-summary כפער פתוח. אם היא מציינת שהפער אמיתי או דורש בירור, השאר אותו בהתאם. השתמש בהערות רק לנקודה שהן מתייחסות אליה; אל תסיק שהערה על פער אחד מבטלת פערים אחרים. התוצאות בטבלאות נשארות כפי שחושבו.
ה-summary חייב להסביר במפורש את הסיבה לתווית. אם בחרת "נדרש בירור", ציין איזה הסבר או נתון צריך לבדוק. אם בחרת "לא לאשר", ציין את הסתירה או דרישת החובה ואת הסיבה שהסבר המתווך לא פתר אותה. אל תחזיר סיכום כללי שאינו תואם לתווית.
החזר JSON בלבד ובדיוק לפי הסכמה. השדה summary הוא משפט חובה שאורכו לפחות תו אחד ומסביר את התווית. strengths ו-weaknesses יהיו מערכים של {text, evidence}. החזר את כל השדות גם כשאין פריטים, עם מערכים ריקים.`;
  const recommendationInput = JSON.stringify({
        databaseComparisons,
        requirementComparisons,
        unparsedRequests: validatedRequirements.unparsedRequests,
        unverifiedClaims: proposal.unverifiedClaims,
        managerNotesForIssueReviewOnly: relevantManagerNotes.map((item) => ({
          finding: item.finding,
          managerComment: item.note,
        })),
      });
  const recommendationFacts = {
    databaseComparisons,
    requirementComparisons,
    unparsedRequests: validatedRequirements.unparsedRequests,
    unverifiedClaims: proposal.unverifiedClaims,
  };
  const modelRecommendation = await requestStructured(
    client, model, recommendationPrompt, recommendationInput,
    RecommendationSchema, "recommendation",
  );
  const activeIssues = buildActiveRecommendationIssues(recommendationFacts, relevantManagerNotes);
  const label = deriveAnalysisRecommendationLabel(recommendationFacts, activeIssues);
  const recommendation = {
    ...modelRecommendation,
    label,
    summary: buildAnalysisRecommendationSummary(
      label,
      activeIssues,
      recommendationFacts,
    ),
    weaknesses: buildRecommendationWeaknesses(recommendationFacts, relevantManagerNotes),
  };

  return {
    property,
    proposal: { ...normalizedProposal, propertyId: normalizedProposal.propertyId },
    unverifiedClaims: proposal.unverifiedClaims,
    requirements: validatedRequirements,
    databaseComparisons,
    requirementComparisons,
    recommendation,
  };
}

export function buildRecommendationWeaknesses(
  facts: {
    databaseComparisons: ReturnType<typeof compareProposalToDatabase>;
    requirementComparisons: ReturnType<typeof evaluateProposalAgainstRequirements>;
    unparsedRequests: z.infer<typeof RequirementsExtractionSchema>["unparsedRequests"];
    unverifiedClaims: UnverifiedProposalClaim[];
  },
  managerNotes: ManagerReviewNote[],
): ValidatedRecommendation["weaknesses"] {
  return buildActiveRecommendationIssues(facts, managerNotes).map((issue) => ({
    text: issue,
    evidence: issue,
  }));
}

export function deriveAnalysisRecommendationLabel(
  facts: {
    databaseComparisons: ReturnType<typeof compareProposalToDatabase>;
    requirementComparisons: ReturnType<typeof evaluateProposalAgainstRequirements>;
    unparsedRequests: z.infer<typeof RequirementsExtractionSchema>["unparsedRequests"];
    unverifiedClaims: UnverifiedProposalClaim[];
  },
  activeIssues: string[],
): ValidatedRecommendation["label"] {
  const hasUnresolvedMismatch = facts.databaseComparisons.some((item) =>
    item.status === "mismatch"
    && issueIsActive(activeIssues, `${recommendationFieldLabel(item.field)} —`)
    && !hasBrokerExplanationForField(facts, item.field)
  ) || facts.requirementComparisons.some((item) =>
    item.status === "mismatch"
    && item.importance === "must"
    && issueIsActive(activeIssues, `${recommendationFieldLabel(item.field)} —`)
    && !hasBrokerExplanationForField(facts, item.field)
  );
  if (hasUnresolvedMismatch) return "לא לאשר";
  if (activeIssues.length) return "נדרש בירור";
  return "מוכן לאישור";
}

function hasBrokerExplanationForField(
  facts: {
    requirementComparisons: ReturnType<typeof evaluateProposalAgainstRequirements>;
    unverifiedClaims: UnverifiedProposalClaim[];
  },
  field: string,
): boolean {
  return facts.requirementComparisons.some((item) =>
    item.field === field && Boolean(item.brokerExplanation?.trim())
  ) || facts.unverifiedClaims.some((claim) => claim.field === field);
}

function buildAnalysisRecommendationSummary(
  label: ValidatedRecommendation["label"],
  activeIssues: string[],
  facts: {
    databaseComparisons: ReturnType<typeof compareProposalToDatabase>;
    requirementComparisons: ReturnType<typeof evaluateProposalAgainstRequirements>;
    unparsedRequests: z.infer<typeof RequirementsExtractionSchema>["unparsedRequests"];
    unverifiedClaims: UnverifiedProposalClaim[];
  },
): string {
  if (label === "מוכן לאישור") {
    return "לא נותרו פערים פתוחים לאחר בדיקת נתוני ההצעה מול המאגר ודרישות הלקוח.";
  }

  const details = buildRecommendationSummary(
    label,
    facts.databaseComparisons,
    facts.requirementComparisons,
    facts.unparsedRequests.length,
    facts.unverifiedClaims.length,
    facts.unverifiedClaims,
  );
  if (details) return details;
  return label === "לא לאשר"
    ? "נמצא פער מהותי שאינו פתור, ולכן אין לאשר את ההצעה."
    : `נדרש בירור: ${activeIssues.slice(0, 2).join("; ")}.`;
}

export function isRecommendationConsistent(
  recommendation: ValidatedRecommendation,
  facts: {
    databaseComparisons: ReturnType<typeof compareProposalToDatabase>;
    requirementComparisons: ReturnType<typeof evaluateProposalAgainstRequirements>;
    unparsedRequests: z.infer<typeof RequirementsExtractionSchema>["unparsedRequests"];
    unverifiedClaims: UnverifiedProposalClaim[];
  },
  managerNotes: ManagerReviewNote[],
): boolean {
  const { label, summary } = recommendation;
  const normalized = summary.trim();
  if (!normalized) return false;
  const issues = buildActiveRecommendationIssues(facts, managerNotes);
  if (!issues.length) return label === "מוכן לאישור";

  if (label === "מוכן לאישור") return false;
  if (label === "לא לאשר") {
    const hasUnresolvedCriticalIssue = facts.databaseComparisons.some((item) =>
      item.status === "mismatch" && issueIsActive(issues, `${recommendationFieldLabel(item.field)} —`)
    ) || facts.requirementComparisons.some((item) =>
      item.status === "mismatch"
      && item.importance === "must"
      && issueIsActive(issues, `${recommendationFieldLabel(item.field)} —`)
    );
    if (!hasUnresolvedCriticalIssue) return false;
  }
  return summaryReferencesActiveIssue(normalized, issues);
}

function issueIsActive(issues: string[], prefix: string): boolean {
  return issues.some((issue) => issue.startsWith(prefix));
}

function summaryReferencesActiveIssue(summary: string, issues: string[]): boolean {
  const normalizedSummary = normalizeRecommendationFinding(summary);
  return issues.some((issue) => {
    const [field] = issue.split(" —", 1);
    const normalizedField = normalizeRecommendationFinding(field);
    return normalizedField.length > 2 && normalizedSummary.includes(normalizedField);
  });
}

function buildActiveRecommendationIssues(
  facts: {
    databaseComparisons: ReturnType<typeof compareProposalToDatabase>;
    requirementComparisons: ReturnType<typeof evaluateProposalAgainstRequirements>;
    unparsedRequests: z.infer<typeof RequirementsExtractionSchema>["unparsedRequests"];
    unverifiedClaims: UnverifiedProposalClaim[];
  },
  managerNotes: ManagerReviewNote[],
): string[] {
  const issues = [
    ...facts.databaseComparisons
      .filter((item) => item.status !== "match")
      .map((item) => `${recommendationFieldLabel(item.field)} — ${recommendationIssueText(item.status)}`),
    ...facts.requirementComparisons
      .filter((item) => item.status !== "match")
      .map((item) => `${recommendationFieldLabel(item.field)} — ${recommendationIssueText(item.status)} (${item.importance})`),
    ...facts.unparsedRequests.map((item) => `${item.quote} — ${item.reason}`),
    ...facts.unverifiedClaims.map((item) => `${item.claim} — ${item.quote}`),
  ];

  const activeIssues = [...issues];
  for (const note of managerNotes) {
    const finding = normalizeRecommendationFinding(`${note.finding} ${note.note}`);
    if (!finding) continue;
    const index = activeIssues.findIndex((issue) => {
      const normalizedIssue = normalizeRecommendationFinding(issue);
      const overlappingTokens = normalizedIssue.split(" ").filter((token) =>
        token.length > 2 && finding.split(" ").includes(token)
      );
      return normalizedIssue.includes(finding)
        || finding.includes(normalizedIssue)
        || (overlappingTokens.length >= 2 && overlappingTokens.length / normalizedIssue.split(" ").length >= 0.5);
    });
    if (index >= 0) activeIssues.splice(index, 1);
  }
  return activeIssues;
}

function recommendationIssueText(status: string): string {
  switch (status) {
    case "missing": return "חסר בהצעה";
    case "mismatch": return "פער בין הנתונים";
    case "unknown": return "לא ניתן לאמת";
    default: return status;
  }
}

function recommendationFieldLabel(field: string): string {
  const labels: Record<string, string> = {
    propertyId: "מזהה הנכס",
    city: "עיר",
    price: "מחיר",
    rooms: "מספר חדרים",
    areaSqm: "שטח",
    floor: "קומה",
    elevator: "מעלית",
    parking: "חניה",
    safeRoom: "ממ״ד",
    accessibility: "נגישות",
  };
  return labels[field] ?? field;
}

function normalizeRecommendationFinding(value: string): string {
  return value.toLocaleLowerCase("he-IL").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function buildRecommendationSummary(
  label: ValidatedRecommendation["label"],
  databaseComparisons: DatabaseComparison[],
  requirementComparisons: RequirementComparison[],
  unparsedRequestCount: number,
  unverifiedClaimCount: number,
  unverifiedClaims: UnverifiedProposalClaim[] = [],
): string {
  const reasons: string[] = [];

  const databaseMismatches = databaseComparisons.filter((item) => item.status === "mismatch");
  const mustMismatches = requirementComparisons.filter(
    (item) => item.status === "mismatch" && item.importance === "must",
  );
  const openMust = requirementComparisons.filter(
    (item) => item.status === "missing" && item.importance === "must",
  );
  const unknowns = requirementComparisons.filter((item) => item.status === "unknown");
  const missingDatabaseFields = databaseComparisons.filter((item) => item.status === "missing");
  const preferenceMismatches = requirementComparisons.filter(
    (item) => (item.status === "missing" || item.status === "mismatch") && item.importance === "preference",
  );

  if (databaseMismatches.length) {
    reasons.push(`סתירות בין הצעת המתווך למאגר: ${formatComparisons(databaseMismatches, "database")}`);
  }
  if (mustMismatches.length) {
    reasons.push(`דרישות חובה של הלקוח אינן מתקיימות לפי הצעת המתווך: ${formatComparisons(mustMismatches, "requirement")}`);
  }
  if (openMust.length) reasons.push(`חסרה בדיקת חובה: ${formatFields(openMust.map((item) => item.field))}`);
  if (unknowns.length) reasons.push(`נתון לא מאומת: ${formatFields(unknowns.map((item) => item.field))}`);
  if (missingDatabaseFields.length) {
    reasons.push(`חסרים פרטים בהצעה ביחס למאגר: ${formatFields(missingDatabaseFields.map((item) => item.field))}`);
  }
  if (unverifiedClaimCount) {
    const claimDescriptions = unverifiedClaims.map((claim) => claim.claim);
    reasons.push(claimDescriptions.length
      ? `טענת מתווך לא אומתה: ${claimDescriptions.join(", ")}`
      : "טענת מתווך לא אומתה.");
  }
  if (unparsedRequestCount) reasons.push("יש בקשת לקוח שאין עליה מידע במאגר, ולכן צריך לברר אותה.");
  if (preferenceMismatches.length) {
    reasons.push(`העדפת הלקוח אינה מתקיימת או לא נבדקה לפי הצעת המתווך: ${formatComparisons(preferenceMismatches, "requirement")}`);
  }

  if (!reasons.length) {
    return label === "מוכן לאישור"
      ? "ההצעה תואמת לדרישות ולנתוני המאגר."
      : label === "לא לאשר"
        ? "נמצאה סתירה מהותית שאינה פתורה."
        : recommendationFallback(label);
  }

  return reasons.slice(0, 2).join("; ").replace(/\.+$/, "") + ".";
}

function formatComparisons(
  comparisons: Array<DatabaseComparison | RequirementComparison>,
  kind: "database" | "requirement",
): string {
  return comparisons.map((item) => {
    const field = formatFields([item.field]);
    if (kind === "database") {
      const comparison = item as DatabaseComparison;
      return `${field} (בהצעה: ${formatSummaryValue(comparison.proposalValue)}; במאגר: ${formatSummaryValue(comparison.databaseValue)})`;
    }

    const comparison = item as RequirementComparison;
    return `${field} (בקשת הלקוח: ${formatSummaryValue(comparison.requestedValue)}; בהצעה: ${formatSummaryValue(comparison.proposalValue)})`;
  }).join(", ");
}

function formatSummaryValue(value: unknown): string {
  if (value === null || value === undefined) return "לא צוין";
  if (typeof value === "boolean") return value ? "כן" : "לא";
  if (typeof value === "number" && value > 1000) {
    return new Intl.NumberFormat("he-IL", { style: "currency", currency: "ILS", maximumFractionDigits: 0 }).format(value);
  }
  return String(value);
}

function formatFields(fields: string[]): string {
  const labels: Record<string, string> = {
    propertyId: "מזהה הנכס",
    city: "עיר",
    price: "מחיר",
    rooms: "מספר חדרים",
    areaSqm: "שטח",
    floor: "קומה",
    elevator: "מעלית",
    parking: "חניה",
    safeRoom: "ממ״ד",
    accessibility: "נגישות",
  };
  return [...new Set(fields)].map((field) => labels[field] ?? field).join(", ");
}

function recommendationFallback(label: ValidatedRecommendation["label"]): string {
  switch (label) {
    case "לא לאשר":
      return "נמצאו פערים מהותיים בהצעה.";
    case "נדרש בירור":
      return "יש פרטים שדורשים בירור.";
    case "מוכן לאישור":
      return "ההצעה תואמת לדרישות ולנתוני המאגר.";
  }
}
