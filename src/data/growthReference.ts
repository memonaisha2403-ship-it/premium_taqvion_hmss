export interface GrowthCurvePoint {
  ageYears: number;
  weightP3: number;
  weightP50: number;
  weightP97: number;
  heightP3: number;
  heightP50: number;
  heightP97: number;
}

// Reference summary percentiles (WHO 0-5y + IAP 5-18y smoothed composite for demo growth chart)
export const GROWTH_CURVE_BOYS: GrowthCurvePoint[] = [
  { ageYears: 0, weightP3: 2.5, weightP50: 3.3, weightP97: 4.3, heightP3: 46, heightP50: 50, heightP97: 54 },
  { ageYears: 1, weightP3: 7.8, weightP50: 9.6, weightP97: 11.8, heightP3: 71, heightP50: 76, heightP97: 81 },
  { ageYears: 2, weightP3: 9.8, weightP50: 12.2, weightP97: 15.1, heightP3: 81, heightP50: 87, heightP97: 93 },
  { ageYears: 4, weightP3: 13.0, weightP50: 16.3, weightP97: 20.6, heightP3: 95, heightP50: 103, heightP97: 111 },
  { ageYears: 6, weightP3: 16.0, weightP50: 20.2, weightP97: 26.5, heightP3: 106, heightP50: 115, heightP97: 124 },
  { ageYears: 8, weightP3: 19.5, weightP50: 24.8, weightP97: 33.8, heightP3: 116, heightP50: 126, heightP97: 136 },
  { ageYears: 10, weightP3: 23.2, weightP50: 30.2, weightP97: 43.0, heightP3: 126, heightP50: 137, heightP97: 148 },
  { ageYears: 12, weightP3: 27.8, weightP50: 37.5, weightP97: 54.5, heightP3: 135, heightP50: 148, heightP97: 161 },
  { ageYears: 14, weightP3: 35.0, weightP50: 47.0, weightP97: 67.0, heightP3: 146, heightP50: 160, heightP97: 174 },
  { ageYears: 16, weightP3: 43.0, weightP50: 56.5, weightP97: 77.5, heightP3: 157, heightP50: 170, heightP97: 182 },
  { ageYears: 18, weightP3: 47.5, weightP50: 61.5, weightP97: 83.0, heightP3: 161, heightP50: 174, heightP97: 186 },
];

export const GROWTH_CURVE_GIRLS: GrowthCurvePoint[] = [
  { ageYears: 0, weightP3: 2.4, weightP50: 3.2, weightP97: 4.2, heightP3: 45, heightP50: 49, heightP97: 53 },
  { ageYears: 1, weightP3: 7.1, weightP50: 8.9, weightP97: 11.3, heightP3: 69, heightP50: 74, heightP97: 79 },
  { ageYears: 2, weightP3: 9.2, weightP50: 11.5, weightP97: 14.6, heightP3: 80, heightP50: 86, heightP97: 92 },
  { ageYears: 4, weightP3: 12.5, weightP50: 15.8, weightP97: 20.5, heightP3: 94, heightP50: 102, heightP97: 110 },
  { ageYears: 6, weightP3: 15.4, weightP50: 19.6, weightP97: 26.2, heightP3: 105, heightP50: 114, heightP97: 123 },
  { ageYears: 8, weightP3: 18.8, weightP50: 24.4, weightP97: 33.6, heightP3: 115, heightP50: 125, heightP97: 135 },
  { ageYears: 10, weightP3: 23.0, weightP50: 30.8, weightP97: 44.0, heightP3: 125, heightP50: 137, heightP97: 149 },
  { ageYears: 12, weightP3: 29.0, weightP50: 39.2, weightP97: 56.0, heightP3: 137, heightP50: 149, heightP97: 161 },
  { ageYears: 14, weightP3: 36.0, weightP50: 47.0, weightP97: 65.0, heightP3: 145, heightP50: 157, heightP97: 168 },
  { ageYears: 16, weightP3: 40.0, weightP50: 51.0, weightP97: 69.0, heightP3: 148, heightP50: 160, heightP97: 171 },
  { ageYears: 18, weightP3: 41.5, weightP50: 52.5, weightP97: 71.0, heightP3: 149, heightP50: 161, heightP97: 172 },
];
