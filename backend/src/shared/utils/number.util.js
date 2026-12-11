/**
 * BIGINT (int8) arrives from PostgreSQL as a decimal string. Money is converted explicitly:
 * a safe integer becomes a Number; anything outside Number.MAX_SAFE_INTEGER stays a decimal
 * string so no precision is ever lost (AI_RULES: never globally coerce int8 to Number).
 */
export const toSafeIntegerOrString = (value) => {
  if (value === null || value === undefined) return value;
  const asNumber = Number(value);
  return Number.isSafeInteger(asNumber) ? asNumber : String(value);
};

// Columns and aliases holding integer paise: amount_paise, total_paise, "amountPaise", "mrrPaise", ...
export const PAISE_FIELD = /(_paise|Paise)$/;
