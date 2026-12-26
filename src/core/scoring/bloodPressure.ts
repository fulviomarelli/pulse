// Blood pressure classification supporting ESH 2023 (Europe) and AHA/ACC 2017 (parity with pulse-mobile).
export type BpTone = "optimal" | "warning" | "alert" | "neutral";
export type BpGuideline = "aha" | "esh";

export type AhaCategory = "normal" | "elevated" | "stage1" | "stage2" | "crisis";
export type EshCategory = "optimal" | "normal" | "highNormal" | "grade1" | "grade2" | "grade3" | "isolatedSystolic";
export type BloodPressureCategory = AhaCategory | EshCategory;

export const BP_CATEGORIES = {
  aha: ["normal", "elevated", "stage1", "stage2", "crisis"],
  esh: ["optimal", "normal", "highNormal", "grade1", "isolatedSystolic", "grade2", "grade3"],
} as const satisfies Record<BpGuideline, readonly BloodPressureCategory[]>;

export const BP_TONE: Record<BloodPressureCategory, "optimal" | "warning" | "alert"> = {
  optimal: "optimal",
  normal: "optimal",
  elevated: "warning",
  highNormal: "warning",
  stage1: "warning",
  grade1: "warning",
  isolatedSystolic: "warning",
  stage2: "alert",
  grade2: "alert",
  crisis: "alert",
  grade3: "alert",
};

export const BP_CATEGORY_META: Record<BloodPressureCategory, { label: string; tone: BpTone }> = {
  optimal: { label: "Optimal", tone: "optimal" },
  normal: { label: "Normal", tone: "optimal" },
  elevated: { label: "Elevated", tone: "warning" },
  highNormal: { label: "High normal", tone: "warning" },
  stage1: { label: "High (Stage 1)", tone: "warning" },
  stage2: { label: "High (Stage 2)", tone: "alert" },
  crisis: { label: "Severe hypertension", tone: "alert" },
  grade1: { label: "Grade 1", tone: "warning" },
  isolatedSystolic: { label: "Isolated systolic", tone: "warning" },
  grade2: { label: "Grade 2", tone: "alert" },
  grade3: { label: "Grade 3", tone: "alert" },
};

export function classifyBloodPressure(
  systolic: number,
  diastolic: number,
  guideline: BpGuideline = "esh",
): BloodPressureCategory {
  if (guideline === "esh") return classifyEsh(systolic, diastolic);
  if (systolic > 180 || diastolic > 120) return "crisis";
  if (systolic >= 140 || diastolic >= 90) return "stage2";
  if (systolic >= 130 || diastolic >= 80) return "stage1";
  if (systolic >= 120 && diastolic < 80) return "elevated";
  return "normal";
}

function classifyEsh(systolic: number, diastolic: number): EshCategory {
  if (systolic >= 180 || diastolic >= 110) return "grade3";
  if (systolic >= 160 || diastolic >= 100) return "grade2";
  if (systolic >= 140 && diastolic < 90) return "isolatedSystolic";
  if (systolic >= 140 || diastolic >= 90) return "grade1";
  if (systolic >= 130 || diastolic >= 85) return "highNormal";
  if (systolic >= 120 || diastolic >= 80) return "normal";
  return "optimal";
}

export function bloodPressureBadge(systolic: number, diastolic: number, guideline: BpGuideline = "esh") {
  const category = classifyBloodPressure(systolic, diastolic, guideline);
  return { category, ...BP_CATEGORY_META[category] };
}

export function formatBloodPressure(
  systolic: number | null | undefined,
  diastolic: number | null | undefined,
): string {
  if (systolic == null || diastolic == null || !Number.isFinite(systolic) || !Number.isFinite(diastolic)) {
    return "--/--";
  }
  return `${Math.round(systolic)}/${Math.round(diastolic)}`;
}
