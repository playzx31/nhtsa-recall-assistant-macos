const TRANSLITERATION: Record<string, number> = {
  A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8,
  J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9,
  S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9,
};
const WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];

export function normalizeVin(value: unknown): string {
  return String(value ?? "").trim().toUpperCase();
}

export function validateVin(value: unknown): { valid: true; vin: string } | { valid: false; vin: string; reason: string } {
  const vin = normalizeVin(value);
  if (vin.length !== 17) return { valid: false, vin, reason: "VIN must contain exactly 17 characters." };
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) {
    return { valid: false, vin, reason: "VIN contains an invalid character (I, O, Q, spaces, or punctuation)." };
  }
  const sum = [...vin].reduce((total, character, index) => {
    const valueAtIndex = /\d/.test(character) ? Number(character) : TRANSLITERATION[character];
    return total + valueAtIndex * WEIGHTS[index];
  }, 0);
  const expected = sum % 11 === 10 ? "X" : String(sum % 11);
  if (vin[8] !== expected) return { valid: false, vin, reason: "VIN check digit is not valid." };
  return { valid: true, vin };
}
