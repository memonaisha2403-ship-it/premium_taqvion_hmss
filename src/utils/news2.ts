import type { AvpuLevel, News2Input, News2Result, News2RiskLevel } from '../types/erIcuOtRad';

export function scoreRespirationRate(rr: number): number {
  if (rr <= 8) return 3;
  if (rr <= 11) return 1;
  if (rr <= 20) return 0;
  if (rr <= 24) return 2;
  return 3;
}

export function scoreSpo2(spo2: number, isScale2: boolean, onSupplementalO2: boolean): number {
  if (!isScale2) {
    if (spo2 <= 91) return 3;
    if (spo2 <= 93) return 2;
    if (spo2 <= 95) return 1;
    return 0;
  }
  // SpO2 Scale 2 (hypercapnic respiratory failure)
  if (spo2 <= 83) return 3;
  if (spo2 <= 85) return 2;
  if (spo2 <= 87) return 1;
  if (spo2 <= 92) return 0;
  if (!onSupplementalO2) return 0; // >=93 on room air = 0
  if (spo2 <= 94) return 1;
  if (spo2 <= 96) return 2;
  return 3;
}

export function scoreSystolicBp(sbp: number): number {
  if (sbp <= 90) return 3;
  if (sbp <= 100) return 2;
  if (sbp <= 110) return 1;
  if (sbp <= 219) return 0;
  return 3;
}

export function scoreHeartRate(hr: number): number {
  if (hr <= 40) return 3;
  if (hr <= 50) return 1;
  if (hr <= 90) return 0;
  if (hr <= 110) return 1;
  if (hr <= 130) return 2;
  return 3;
}

export function scoreConsciousness(avpu: AvpuLevel): number {
  return avpu === 'A' ? 0 : 3;
}

export function scoreTemperature(tempC: number): number {
  if (tempC <= 35.0) return 3;
  if (tempC <= 36.0) return 1;
  if (tempC <= 38.0) return 0;
  if (tempC <= 39.0) return 1;
  return 2;
}

/**
 * Computes Royal College of Physicians (RCP) NEWS2 total score and clinical risk band.
 * Note: Clinical governance sign-off is required before live patient care use.
 */
export function calculateNews2(input: News2Input): News2Result {
  const componentScores = {
    respirationRate: scoreRespirationRate(input.respirationRate),
    spo2: scoreSpo2(input.spo2, input.isHypercapnicScale2, input.onSupplementalO2),
    airOrO2: input.onSupplementalO2 ? 2 : 0,
    systolicBp: scoreSystolicBp(input.systolicBp),
    heartRate: scoreHeartRate(input.heartRate),
    consciousness: scoreConsciousness(input.consciousness),
    temperature: scoreTemperature(input.tempCelsius),
  };

  const totalScore =
    componentScores.respirationRate +
    componentScores.spo2 +
    componentScores.airOrO2 +
    componentScores.systolicBp +
    componentScores.heartRate +
    componentScores.consciousness +
    componentScores.temperature;

  const hasExtremeSingleParam = Object.values(componentScores).some((v) => v === 3);

  let riskLevel: News2RiskLevel;
  let escalationGuidance: string;

  if (totalScore >= 7) {
    riskLevel = 'high';
    escalationGuidance =
      'HIGH RISK (Score >= 7): Immediate emergency assessment by Critical Care / Intensivist team; continuous bedside monitoring.';
  } else if (totalScore >= 5) {
    riskLevel = 'medium';
    escalationGuidance =
      'MEDIUM RISK (Score 5-6): Key threshold — urgent clinician review within 30 mins, sepsis screen & consider ICU escalation.';
  } else if (hasExtremeSingleParam) {
    riskLevel = 'low_medium';
    escalationGuidance =
      'LOW-MEDIUM RISK (Single parameter score 3): Urgent registered-nurse & duty-doctor bedside review within 1 hour.';
  } else {
    riskLevel = 'low';
    escalationGuidance =
      'LOW RISK (Score 0-4): Continue routine ICU/ward observation frequency.';
  }

  return {
    totalScore,
    riskLevel,
    hasExtremeSingleParam,
    componentScores,
    escalationGuidance,
  };
}
