import type { AllergyRecord, ClinicalDrugAlert, PrescriptionItem } from '../types/emr';

export const DEMO_CLINICAL_RULE_NOTICE =
  'Advisory alerts use a demo clinical rule set only. A licensed clinical drug database (e.g. CIMS / Lexicomp / First Databank) must replace it before real clinical use.';

const CROSS_REACTIVITY_MAP: Record<string, string[]> = {
  penicillin: ['penicillin', 'amoxicillin', 'ampicillin', 'augmentin', 'piperacillin', 'cephalosporin'],
  cephalosporin: ['cephalosporin', 'cefixime', 'cefuroxime', 'ceftriaxone'],
  nsaid: ['nsaid', 'ibuprofen', 'diclofenac', 'aceclofenac', 'etoricoxib', 'ketorolac', 'aspirin', 'salicylate'],
  sulfa: ['sulfa', 'sulfonamide', 'cotrimoxazole', 'septran', 'furosemide', 'glimepiride'],
  fluoroquinolone: ['fluoroquinolone', 'ciprofloxacin', 'levofloxacin', 'ofloxacin', 'moxifloxacin'],
  macrolide: ['macrolide', 'azithromycin', 'erythromycin', 'clarithromycin'],
  paracetamol: ['paracetamol', 'acetaminophen', 'dolo', 'calpol'],
};

export function evaluatePrescriptionAlerts(
  items: Pick<PrescriptionItem, 'drugId' | 'genericName' | 'brandName' | 'drugClass' | 'allergyGroup'>[],
  allergies: AllergyRecord[]
): ClinicalDrugAlert[] {
  const alerts: ClinicalDrugAlert[] = [];
  const activeAllergies = allergies.filter((a) => a.status === 'active');

  // 1. Drug-allergy checks
  items.forEach((item) => {
    const itemTokens = [
      item.genericName.toLowerCase(),
      item.brandName.toLowerCase(),
      item.drugClass.toLowerCase(),
      item.allergyGroup.toLowerCase(),
    ].join(' ');

    activeAllergies.forEach((alg) => {
      const sub = alg.substance.toLowerCase();
      const algCls = (alg.drugClass || '').toLowerCase();
      const related = [
        ...(CROSS_REACTIVITY_MAP[algCls] ?? []),
        ...(CROSS_REACTIVITY_MAP[sub] ?? []),
        sub,
        algCls,
      ].filter(Boolean);

      const matched = related.some((kw) => itemTokens.includes(kw));
      if (matched) {
        alerts.push({
          id: `alg-${item.drugId}-${alg.id}`,
          severity: alg.severity === 'severe' || alg.severity === 'life_threatening' ? 'high' : 'moderate',
          alertType: 'drug_allergy',
          drugName: `${item.genericName} (${item.brandName})`,
          title: `Allergy Alert: ${alg.substance} (${alg.severity.replace('_', ' ')})`,
          detail: `Patient has documented ${alg.severity.replace('_', ' ')} allergy to "${alg.substance}" (${alg.reaction}). Prescribing ${item.genericName} may trigger cross-reactivity.`,
        });
      }
    });
  });

  // 2. Duplicate drug or duplicate therapeutic class within the prescription
  const seenGenerics = new Map<string, string>();
  const seenClasses = new Map<string, string>();

  items.forEach((item) => {
    const genKey = item.genericName.trim().toLowerCase();
    const clsKey = item.drugClass.trim().toLowerCase();

    if (seenGenerics.has(genKey)) {
      alerts.push({
        id: `dup-gen-${item.drugId}`,
        severity: 'high',
        alertType: 'duplicate_therapy',
        drugName: `${item.genericName} (${item.brandName})`,
        title: `Duplicate Drug: ${item.genericName}`,
        detail: `${item.genericName} appears multiple times on this prescription (${seenGenerics.get(genKey)} & ${item.brandName}).`,
      });
    } else {
      seenGenerics.set(genKey, item.brandName);
    }

    if (seenClasses.has(clsKey) && seenClasses.get(clsKey) !== item.brandName) {
      alerts.push({
        id: `dup-cls-${item.drugId}-${clsKey}`,
        severity: 'moderate',
        alertType: 'duplicate_therapy',
        drugName: `${item.genericName} (${item.brandName})`,
        title: `Duplicate Therapeutic Class: ${item.drugClass}`,
        detail: `${item.brandName} shares class "${item.drugClass}" with ${seenClasses.get(clsKey)}. Confirm intentional dual therapy.`,
      });
    } else {
      seenClasses.set(clsKey, item.brandName);
    }
  });

  return alerts;
}
