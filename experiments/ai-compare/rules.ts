// The business rules each message is read under. The same list goes to every version. Written before any test call.
import { DEFAULT_SCORING_RULE_LIST, DEFAULT_WRITING_RULES } from "@lr/core";
export const RULES = {
  agency: { scoring: [...DEFAULT_SCORING_RULE_LIST], writing: [...DEFAULT_WRITING_RULES] },
  school: {
    scoring: [
      "The business: SomeSchool, a business school. It offers MBA, PGDM and PGDBM programmes and diplomas or certificates in marketing, finance, HR, operations, supply chain, banking, healthcare management, international business, retail, media and advertising; full time, part time, weekend, online and by distance learning. Default currency: INR.",
      "Raises the score: names a course or subject we offer.",
      "Raises the score: asks about admission, eligibility, fees or start dates.",
      "Raises the score: wants to join now or in the next intake.",
      "Raises the score: gives their studies or work experience.",
      "Lowers the score: a vague message that names no course or question.",
      "Lowers the score: asks for something we don't teach (school or bachelor's degrees, law, medicine, cooking).",
      "Lowers the score: a current or past student asking for support, not a new place.",
      "75 or above means an adviser should call today.",
    ],
    writing: DEFAULT_WRITING_RULES.map((r) => r.replace("Demo Studio", "SomeSchool")),
  },
} as const;
export type RuleSet = keyof typeof RULES;
