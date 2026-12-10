export interface PaymentTransaction {
  id: string;
  date: string;
  amount: number;
  counterparty: string;
  counterpartyIban: string;
  description: string;
  reference: string;
}

export interface ParsedPaymentCsv {
  headers: string[];
  records: string[][];
  transactions: PaymentTransaction[];
}

const FIRST_LINE_BREAK = /\r?\n/;
const UTF8_BOM = /^\uFEFF/;
const CURRENCY_SPACES = /[€\s]/g;
const DOTS = /\./g;
const INVALID_AMOUNT_CHARACTERS = /[^0-9.+-]/g;
const CSV_SPECIAL_CHARACTERS = /[",\r\n]/;

function countDelimiter(line: string, delimiter: string) {
  let count = 0;
  let quoted = false;
  for (const character of line) {
    if (character === '"') {
      quoted = !quoted;
    } else if (!quoted && character === delimiter) {
      count++;
    }
  }
  return count;
}

export function parseCsvRecords(csv: string): string[][] {
  const firstLine = csv.split(FIRST_LINE_BREAK, 1)[0] ?? "";
  const delimiter = [",", ";", "\t"].reduce(
    (best, candidate) => {
      const count = countDelimiter(firstLine, candidate);
      return count > best.count ? { delimiter: candidate, count } : best;
    },
    { delimiter: ",", count: -1 }
  ).delimiter;
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;

  for (let index = 0; index < csv.length; index++) {
    const character = csv[index];
    if (character === '"') {
      if (quoted && csv[index + 1] === '"') {
        field += '"';
        index++;
      } else {
        quoted = !quoted;
      }
      continue;
    }
    if (quoted) {
      field += character;
      continue;
    }
    if (character === delimiter) {
      record.push(field);
      field = "";
      continue;
    }
    if (character === "\n" || character === "\r") {
      if (character === "\r" && csv[index + 1] === "\n") {
        index++;
      }
      record.push(field);
      if (record.some((value) => value.trim())) {
        records.push(record);
      }
      record = [];
      field = "";
      continue;
    }
    field += character;
  }
  record.push(field);
  if (record.some((value) => value.trim())) {
    records.push(record);
  }
  if (quoted) {
    throw new Error("The CSV contains an unclosed quoted field.");
  }
  return records;
}

function parseAmount(value: string): number | null {
  let normalized = value.trim().replace(CURRENCY_SPACES, "");
  if (!normalized) {
    return null;
  }
  const comma = normalized.lastIndexOf(",");
  const period = normalized.lastIndexOf(".");
  if (comma >= 0 && period >= 0) {
    const decimalSeparator = comma > period ? "," : ".";
    const thousandsSeparator = decimalSeparator === "," ? "." : ",";
    normalized = normalized
      .split(thousandsSeparator)
      .join("")
      .replace(decimalSeparator, ".");
  } else if (comma >= 0) {
    normalized = normalized.replace(DOTS, "").replace(",", ".");
  }
  const amount = Number(normalized.replace(INVALID_AMOUNT_CHARACTERS, ""));
  return Number.isFinite(amount) ? amount : null;
}

function normalizedHeaders(records: string[][]) {
  return records[0]?.map((header) =>
    header
      .replace(UTF8_BOM, "")
      .trim()
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
  );
}

async function transactionId(
  date: string,
  amount: number,
  counterparty: string,
  counterpartyIban: string,
  description: string,
  reference: string
) {
  const canonical = [
    date.trim(),
    amount.toFixed(2),
    counterparty.trim().toLocaleLowerCase(),
    counterpartyIban.trim().toUpperCase(),
    description.trim().toLocaleLowerCase(),
    reference.trim().toLocaleLowerCase(),
  ].join("\u0000");
  const bytes = new TextEncoder().encode(canonical);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

export async function parsePaymentCsv(
  contents: string
): Promise<ParsedPaymentCsv> {
  const records = parseCsvRecords(contents.replace(UTF8_BOM, ""));
  const rawHeaders =
    records[0]?.map((header) => header.replace(UTF8_BOM, "").trim()) ?? [];
  const headers = normalizedHeaders(records);
  if (!headers?.length) {
    throw new Error("The selected CSV file is empty.");
  }
  const column = (...names: string[]) =>
    headers.findIndex((header) => names.includes(header));
  const dateIndex = column("datum", "date", "rentedatum", "value date");
  const amountIndex = column("bedrag", "amount");
  if (dateIndex < 0 || amountIndex < 0) {
    throw new Error(
      'Could not find the required "Datum" and "Bedrag" columns in this CSV.'
    );
  }
  const counterpartyIndex = column("naam tegenpartij", "counterparty name");
  const ibanIndex = column("tegenrekening iban/bban", "counterparty iban");
  const referenceIndex = column(
    "betalingskenmerk",
    "transactiereferentie",
    "volgnr",
    "reference",
    "import id"
  );
  const descriptionIndices = [
    column("omschrijving-1", "description-1"),
    column("omschrijving-2", "description-2"),
    column("omschrijving-3", "description-3"),
    column("omschrijving", "description"),
  ].filter((index) => index >= 0);

  const transactions = await Promise.all(
    records.slice(1).map(async (record, index) => {
      const date = record[dateIndex]?.trim() ?? "";
      const amount = parseAmount(record[amountIndex] ?? "");
      if (!date || amount === null) {
        throw new Error(
          `CSV row ${index + 2} is missing a date or has an invalid amount.`
        );
      }
      const reference =
        (referenceIndex >= 0 ? record[referenceIndex]?.trim() : "") || "";
      const description = descriptionIndices
        .map((columnIndex) => record[columnIndex]?.trim() ?? "")
        .filter(Boolean)
        .join(" · ");
      const counterpartyIban =
        (ibanIndex >= 0 ? record[ibanIndex]?.trim() : "") || "";
      const counterparty =
        (counterpartyIndex >= 0 ? record[counterpartyIndex]?.trim() : "") ||
        "Unknown counterparty";
      const providedId = headers.includes("import id")
        ? record[headers.indexOf("import id")]?.trim()
        : "";

      return {
        id:
          providedId ||
          (await transactionId(
            date,
            amount,
            counterparty,
            counterpartyIban,
            description,
            reference
          )),
        date,
        amount,
        counterparty,
        counterpartyIban,
        description,
        reference,
      };
    })
  );

  return { headers: rawHeaders, records, transactions };
}

export function serializeCsv(records: string[][]) {
  return records
    .map((record) =>
      record
        .map((field) => {
          const value = String(field ?? "");
          return CSV_SPECIAL_CHARACTERS.test(value)
            ? `"${value.replace(/"/g, '""')}"`
            : value;
        })
        .join(",")
    )
    .join("\r\n");
}
