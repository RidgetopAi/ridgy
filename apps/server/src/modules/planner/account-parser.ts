export interface ParsedMasterAccount {
  accountCode: string;
  name: string;
  dbaName: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  phone: string | null;
  contactName: string | null;
  creditLine: number | null;
}

function titleCaseCity(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\b([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

function cleanWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function isBoilerplateLine(line: string): boolean {
  if (!line) return true;
  if (/^Master Account List\b/i.test(line)) return true;
  if (/^Rep:\s*/i.test(line)) return true;
  if (/^Account\s+Account Name\b/i.test(line)) return true;
  if (/^Total Across\s+\d+\s+Accounts\b/i.test(line)) return true;
  return false;
}

/**
 * Matches an account code at the start of a row in the Master Account List PDF:
 * e.g. `1UNI690SHA`, `CARP411ROA`, `CARPRT4GRE`, `HALLRT2EVI`, `WOOD111GAL`.
 * Requires 8-12 uppercase alphanumeric characters with at least 1 digit and 3 letters.
 */
function matchAccountStart(line: string): { code: string; rest: string } | null {
  const m = line.match(/^([A-Z0-9]{8,12})\s+(.+)$/);
  if (!m) return null;
  const code = m[1];
  const letterCount = (code.match(/[A-Z]/g) ?? []).length;
  const digitCount = (code.match(/\d/g) ?? []).length;
  if (letterCount < 3 || digitCount < 1) return null;
  return { code, rest: m[2] };
}

/**
 * Splits `[Name + optional T/A/DBA] + [Street Address] + [City]` given the text before `, ST ZIP`.
 */
function splitNameAddressCity(preStateText: string, rawLines: string[]): {
  name: string;
  dbaName: string | null;
  address: string | null;
  city: string | null;
} {
  // Identify T/A or DBA line if present in rawLines before the street address
  let dbaName: string | null = null;
  const cleanedLines = rawLines.map(cleanWhitespace).filter(Boolean);

  // Locate where the street address begins in preStateText:
  // Either `PO BOX <num>`, `PO DRAWER <num>`, or a street number like `6905 ROANOKE...`, `1250-B TRAPPER...`
  // Note: avoid matching a leading `1 UNITED...` or `7867 LLC` at index 0 of the company name,
  // or `#5284` in `SHERWIN WILLIAMS #5284`.
  const addrStartPatterns = [
    /\b(PO\s+(?:BOX|DRAWER)\s+\d+)\b/i,
    /(?<=\s)(?<!#)(\d{1,5}(?:-[A-Z0-9]+)?(?:\s+[A-Z])?\s+(?!LLC\b|INC\b|CO\b|UNITED\b)[A-Z0-9][A-Z0-9.'-]*)/,
  ];

  let workingText = preStateText;
  const extractedQualifiers: string[] = [];

  // Pull inline `SUITE 106`, `UNIT C`, or `P O BOX 1210` that precede a street number
  // so they don't split across name/address boundaries
  workingText = workingText.replace(
    /\s+((?:SUITE|STE|UNIT)\s+[A-Z0-9-]+|P\s+O\s+BOX\s+\d+)(?=\s+\d{1,5}(?:-[A-Z])?\s+)/gi,
    (_, q: string) => {
      extractedQualifiers.push(cleanWhitespace(q));
      return ' ';
    }
  );
  workingText = cleanWhitespace(workingText);

  let addrStartIdx = -1;
  // Prefer `PO BOX` / `PO DRAWER` when no street address exists
  const poMatch = workingText.match(addrStartPatterns[0]);
  if (poMatch && poMatch.index !== undefined && poMatch.index > 0) {
    addrStartIdx = poMatch.index;
  } else {
    // Find matches of street numbers starting after at least 4 chars of company name
    const streetRegex =
      /\s(\d{1,5}(?:-[A-Z])?\s+(?:[A-Z]\s+)?(?:[NSEW]\s+)?(?:[A-Z0-9][A-Z0-9.'-]*\s+){0,4}?(?:ROAD|RD|STREET|ST|AVENUE|AVE|DRIVE|DR|BLVD|BOULEVARD|HIGHWAY|HWY|PLACE|PL|COURT|CT|CIRCLE|CIR|TRAIL|TRACE|RUN|LANE|LN|WAY|PIKE|PKWY|PARKWAY)\b)/gi;
    let m: RegExpExecArray | null;
    while ((m = streetRegex.exec(workingText)) !== null) {
      // Ensure it's not preceded by `#` (store number)
      const prevChar = workingText[m.index - 1] ?? '';
      if (prevChar === '#') continue;
      if (m.index >= 3) {
        addrStartIdx = m.index + 1;
        break;
      }
    }
  }

  let namePart = workingText;
  let addrAndCity = '';

  if (addrStartIdx > 0) {
    namePart = cleanWhitespace(workingText.slice(0, addrStartIdx));
    addrAndCity = cleanWhitespace(workingText.slice(addrStartIdx));
  }

  // Extract any remaining trailing UNIT/SUITE/P O BOX qualifiers that belong to address rather than name
  const trailingUnitMatch = namePart.match(/\s+((?:SUITE|STE|UNIT)\s+[A-Z0-9-]+|P\s+O\s+BOX\s+\d+)$/i);
  if (trailingUnitMatch) {
    extractedQualifiers.push(cleanWhitespace(trailingUnitMatch[1]));
    namePart = cleanWhitespace(namePart.slice(0, trailingUnitMatch.index));
  }
  const extraAddrPrefix = extractedQualifiers.join(', ');

  // Split DBA / T/A out of namePart
  const dbaMatch = namePart.match(/^(.+?)\s+(?:T\/A|DBA)\s+(.+)$/i);
  let name = namePart;
  if (dbaMatch) {
    name = cleanWhitespace(dbaMatch[1]);
    dbaName = cleanWhitespace(dbaMatch[2]);
  } else {
    // Also check raw lines in case T/A was on line 2
    const taLine = cleanedLines.find((l) => /^(?:T\/A|DBA)\s+/i.test(l));
    if (taLine) {
      const m = taLine.match(/^(?:T\/A|DBA)\s+(.+)$/i);
      if (m) dbaName = cleanWhitespace(m[1]);
    }
  }

  // Separate Street Address from City inside addrAndCity
  let address: string | null = null;
  let city: string | null = null;

  if (addrAndCity) {
    const poAddrMatch = addrAndCity.match(/^(PO\s+(?:BOX|DRAWER)\s+\d+)\s+(.+)$/i);
    if (poAddrMatch) {
      address = cleanWhitespace(poAddrMatch[1]);
      city = titleCaseCity(poAddrMatch[2]);
    } else {
      // Match up through street suffix + optional highway number / directional / suite
      const addrEndMatch = addrAndCity.match(
        /^(.+?\b(?:ROAD|RD|STREET|ST|AVENUE|AVE|DRIVE|DR|BLVD|BOULEVARD|HIGHWAY|HWY|PLACE|PL|COURT|CT|CIRCLE|CIR|TRAIL|TRACE|RUN|LANE|LN|WAY|PIKE|PKWY|PARKWAY)\b(?:\s+(?:RT\s+\d+\s+[NSEW]|\d+(?:\s+[NSEW])?|NE|NW|SE|SW|[NSEW])(?:\s+STE\s+[A-Z0-9-]+)?|\s+STE\s+[A-Z0-9-]+)?)\s+([A-Z][A-Z .'-]+)$/i
      );
      if (addrEndMatch) {
        address = cleanWhitespace(
          extraAddrPrefix ? `${addrEndMatch[1]}, ${extraAddrPrefix}` : addrEndMatch[1]
        );
        city = titleCaseCity(addrEndMatch[2]);
      } else {
        // Fallback: last 1 word is city
        const parts = addrAndCity.split(/\s+/);
        if (parts.length >= 2) {
          city = titleCaseCity(parts[parts.length - 1]);
          address = cleanWhitespace(parts.slice(0, -1).join(' '));
        } else {
          address = addrAndCity;
        }
      }
    }
  }

  return {
    name: name || preStateText,
    dbaName,
    address,
    city,
  };
}

/**
 * Parses extracted text from Ridgy's `Master_Account_List.pdf` (or CSV fallback)
 * into structured account records.
 */
export function parseMasterAccountListText(text: string): ParsedMasterAccount[] {
  const normalized = text.replace(/\r\n?/g, '\n');

  // CSV fallback if file looks comma-separated with a header row
  const firstNonEmpty = normalized
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  if (firstNonEmpty && firstNonEmpty.includes(',') && /account/i.test(firstNonEmpty)) {
    const csvParsed = parseCsvAccountList(normalized);
    if (csvParsed.length > 0) return csvParsed;
  }

  const lines = normalized.split('\n').map((l) => l.trim());
  const rawRecords: Array<{ code: string; lines: string[] }> = [];
  let current: { code: string; lines: string[] } | null = null;

  for (const line of lines) {
    if (isBoilerplateLine(line)) continue;

    const started = matchAccountStart(line);
    if (started) {
      if (current) rawRecords.push(current);
      current = { code: started.code, lines: [started.rest] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) rawRecords.push(current);

  const results: ParsedMasterAccount[] = [];
  const seenCodes = new Set<string>();

  for (const rec of rawRecords) {
    if (seenCodes.has(rec.code)) continue;
    seenCodes.add(rec.code);

    const collapsed = cleanWhitespace(rec.lines.join(' '));

    // 1. Trailing credit line ($12,500 or $0)
    let creditLine: number | null = null;
    let body = collapsed;
    const creditMatch = body.match(/\$([\d,]+)\s*$/);
    if (creditMatch) {
      creditLine = Number.parseInt(creditMatch[1].replace(/,/g, ''), 10);
      body = cleanWhitespace(body.slice(0, creditMatch.index));
    }

    // 2. Phone number `(434) 439-4140`
    let phone: string | null = null;
    let contactName: string | null = null;
    let beforePhone = body;
    const phoneMatch = body.match(/(\(\d{3}\)\s*\d{3}-\d{4})/);
    if (phoneMatch && phoneMatch.index !== undefined) {
      phone = cleanWhitespace(phoneMatch[1]);
      beforePhone = cleanWhitespace(body.slice(0, phoneMatch.index));
      const rawContact = cleanWhitespace(body.slice(phoneMatch.index + phoneMatch[0].length));
      if (rawContact && rawContact !== '—' && rawContact !== '-' && rawContact !== '--') {
        contactName = rawContact;
      }
    }

    // 3. State + Zip at the end of `beforePhone`: `, VA 24502` or `, VA 24501-5004`
    let state: string | null = null;
    let zip: string | null = null;
    let preState = beforePhone;
    const stateZipMatch = beforePhone.match(/,\s*([A-Z]{2})\s+(\d{5}(?:-\d{4})?)\s*$/);
    if (stateZipMatch && stateZipMatch.index !== undefined) {
      state = stateZipMatch[1];
      zip = stateZipMatch[2];
      preState = cleanWhitespace(beforePhone.slice(0, stateZipMatch.index));
    }

    // 4. Split Name (+ DBA/T/A), Street Address, and City
    const { name, dbaName, address, city } = splitNameAddressCity(preState, rec.lines);

    results.push({
      accountCode: rec.code,
      name,
      dbaName,
      address,
      city,
      state,
      zip,
      phone,
      contactName,
      creditLine,
    });
  }

  return results;
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseCsvAccountList(text: string): ParsedMasterAccount[] {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];

  const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
  const idx = (patterns: RegExp[]) =>
    headers.findIndex((h) => patterns.some((p) => p.test(h)));

  const codeIdx = idx([/^account\s*code$/i, /^code$/i, /^account$/i]);
  const nameIdx = idx([/account\s*name/i, /^name$/i, /dealer/i]);
  if (nameIdx === -1) return [];

  const dbaIdx = idx([/dba|t\/a/i]);
  const addrIdx = idx([/address/i]);
  const cityIdx = idx([/^city$/i]);
  const stateIdx = idx([/^state$|^st$/i]);
  const zipIdx = idx([/zip/i]);
  const phoneIdx = idx([/phone/i]);
  const contactIdx = idx([/contact/i]);
  const creditIdx = idx([/credit/i]);

  const out: ParsedMasterAccount[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    const name = cols[nameIdx]?.trim();
    if (!name) continue;
    const rawCode = codeIdx >= 0 ? cols[codeIdx]?.trim() : '';
    const accountCode =
      rawCode ||
      `${name.replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 8)}${String(i).padStart(2, '0')}`;
    const rawCredit = creditIdx >= 0 ? cols[creditIdx]?.replace(/[$,\s]/g, '') : '';
    const creditLine = rawCredit && /^\d+$/.test(rawCredit) ? Number.parseInt(rawCredit, 10) : null;

    out.push({
      accountCode,
      name,
      dbaName: dbaIdx >= 0 && cols[dbaIdx] ? cols[dbaIdx] : null,
      address: addrIdx >= 0 && cols[addrIdx] ? cols[addrIdx] : null,
      city: cityIdx >= 0 && cols[cityIdx] ? titleCaseCity(cols[cityIdx]) : null,
      state: stateIdx >= 0 && cols[stateIdx] ? cols[stateIdx].toUpperCase() : null,
      zip: zipIdx >= 0 && cols[zipIdx] ? cols[zipIdx] : null,
      phone: phoneIdx >= 0 && cols[phoneIdx] ? cols[phoneIdx] : null,
      contactName:
        contactIdx >= 0 && cols[contactIdx] && cols[contactIdx] !== '—' ? cols[contactIdx] : null,
      creditLine,
    });
  }
  return out;
}
