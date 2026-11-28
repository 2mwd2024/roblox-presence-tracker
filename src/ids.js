import crypto from 'node:crypto';

/**
 * A report id: digits only, 12 of them, random and deliberately not in any
 * order, so consecutive reports share no prefix and ids tell you nothing about
 * when they were made. Meant to be searchable inside the PDF and the CSVs.
 *
 *   4820 1937 5644
 */
export function newReportId(digits = 12) {
  let id = String(crypto.randomInt(1, 10));
  for (let i = 1; i < digits; i++) id += crypto.randomInt(0, 10);
  return id;
}

/** "4820 1937 5644" for display, the digits stay intact for searching. */
export function displayReportId(id) {
  return String(id).replace(/(\d{4})(?=\d)/g, '$1 ');
}
