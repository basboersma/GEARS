import { Readable } from "node:stream";
import type { PaymentTransaction } from "@/lib/treasurer-payments";
import { parsePaymentCsv, serializeCsv } from "@/lib/treasurer-payments";

const rootDriveFolderId =
  process.env.GOOGLE_DRIVE_FOLDER_ID || "1zjSIzFlh8dEHVdGDZoRKWkC7vROWPG1A";
const impersonatedUserEmail =
  process.env.GOOGLE_IMPERSONATED_USER_EMAIL?.trim() || undefined;

const UNCONFIGURED_MESSAGE =
  "Google Drive integration is not configured. Add GOOGLE_SERVICE_ACCOUNT_JSON and verify the service account email is valid.";

function parseServiceAccountJson() {
  const rawJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;

  if (!rawJson) {
    return null;
  }

  try {
    return JSON.parse(rawJson) as {
      client_email?: string;
      private_key?: string;
    };
  } catch (error) {
    console.error("Invalid GOOGLE_SERVICE_ACCOUNT_JSON config", error);
    return {
      error:
        "GOOGLE_SERVICE_ACCOUNT_JSON is invalid JSON. Check the downloaded service account file and make sure it is pasted as a valid JSON string.",
    };
  }
}

async function getDriveClients() {
  const serviceAccount = parseServiceAccountJson();

  if (!serviceAccount) {
    console.warn(UNCONFIGURED_MESSAGE, {
      hasFolderId: Boolean(rootDriveFolderId),
    });
    return { error: UNCONFIGURED_MESSAGE } as const;
  }

  if ("error" in serviceAccount) {
    return { error: serviceAccount.error } as const;
  }

  if (!(serviceAccount.private_key && serviceAccount.client_email)) {
    console.warn(UNCONFIGURED_MESSAGE, {
      hasServiceAccountJson: Boolean(serviceAccount),
      hasFolderId: Boolean(rootDriveFolderId),
    });
    return { error: UNCONFIGURED_MESSAGE } as const;
  }

  const { google } = await import("googleapis");

  // Impersonate a real Workspace user so files count against their Drive storage, not the service account's.
  const auth = new google.auth.JWT({
    email: serviceAccount.client_email,
    key: serviceAccount.private_key,
    scopes: [
      "https://www.googleapis.com/auth/drive",
      "https://www.googleapis.com/auth/docs",
      "https://www.googleapis.com/auth/calendar",
      "https://www.googleapis.com/auth/spreadsheets",
    ],
    subject: impersonatedUserEmail,
  });

  return {
    drive: google.drive({ version: "v3", auth }),
    docs: google.docs({ version: "v1", auth }),
    sheets: google.sheets({ version: "v4", auth }),
  } as const;
}

export async function syncGoogleCalendar({
  calendarId,
  events,
}: {
  calendarId: string;
  events: {
    id: string;
    title: string;
    description: string;
    location: string;
    start: string;
    end: string;
  }[];
}) {
  const serviceAccount = parseServiceAccountJson();
  if (
    !serviceAccount ||
    "error" in serviceAccount ||
    !(serviceAccount.client_email && serviceAccount.private_key)
  ) {
    return { success: false as const, error: UNCONFIGURED_MESSAGE };
  }
  try {
    const { google } = await import("googleapis");
    const auth = new google.auth.JWT({
      email: serviceAccount.client_email,
      key: serviceAccount.private_key,
      scopes: ["https://www.googleapis.com/auth/calendar"],
      subject: impersonatedUserEmail,
    });
    const calendar = google.calendar({ version: "v3", auth });
    await Promise.all(
      events.map((event) =>
        calendar.events.insert({
          calendarId,
          requestBody: {
            summary: event.title,
            description: event.description,
            location: event.location || undefined,
            start: { dateTime: event.start },
            end: { dateTime: event.end },
            extendedProperties: { private: { gearsAgendaId: event.id } },
          },
        })
      )
    );
    return { success: true as const };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return {
      success: false as const,
      error: `Google Calendar sync failed: ${message}`,
    };
  }
}

type DriveClient = Exclude<
  Awaited<ReturnType<typeof getDriveClients>>,
  { error: string }
>["drive"];

export interface GoogleDriveTreeNode {
  id: string;
  name: string;
  kind: "folder" | "file";
  mimeType?: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
  thumbnailLink?: string;
  webContentLink?: string;
  children?: GoogleDriveTreeNode[];
}

const FOLDER_MIME_TYPE = "application/vnd.google-apps.folder";

export async function listGoogleDriveTree(folderId: string) {
  const clients = await getDriveClients();

  if ("error" in clients) {
    return { success: false as const, error: clients.error };
  }

  const listFolder = async (
    parentId: string
  ): Promise<GoogleDriveTreeNode[]> => {
    const response = await clients.drive.files.list({
      q: `'${parentId}' in parents and trashed = false`,
      fields:
        "files(id,name,mimeType,size,modifiedTime,webViewLink,thumbnailLink,webContentLink)",
      orderBy: "folder,name",
      pageSize: 1000,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });

    const nodes = await Promise.all(
      (response.data.files ?? []).map(
        async (file): Promise<GoogleDriveTreeNode | null> => {
          if (!(file.id && file.name && file.mimeType)) {
            return null;
          }
          if (file.mimeType === FOLDER_MIME_TYPE) {
            return {
              id: file.id,
              name: file.name,
              kind: "folder" as const,
              children: await listFolder(file.id),
            };
          }
          return {
            id: file.id,
            name: file.name,
            kind: "file" as const,
            mimeType: file.mimeType,
            size: file.size ?? undefined,
            modifiedTime: file.modifiedTime ?? undefined,
            webViewLink: file.webViewLink ?? undefined,
            thumbnailLink: file.thumbnailLink ?? undefined,
            webContentLink: file.webContentLink ?? undefined,
          };
        }
      )
    );
    return nodes.filter((node): node is GoogleDriveTreeNode => node !== null);
  };

  try {
    return { success: true as const, files: await listFolder(folderId) };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return {
      success: false as const,
      error: `Failed to list Google Drive files: ${message}`,
    };
  }
}

export async function uploadGoogleDriveFile({
  folderId,
  file,
  description,
}: {
  folderId: string;
  file: File;
  description?: string;
}) {
  const clients = await getDriveClients();

  if ("error" in clients) {
    return { success: false as const, error: clients.error };
  }

  try {
    const uploaded = await clients.drive.files.create({
      requestBody: { name: file.name, parents: [folderId], description },
      media: {
        mimeType: file.type || "application/octet-stream",
        body: Readable.from(Buffer.from(await file.arrayBuffer())),
      },
      fields: "id,name,mimeType,size,modifiedTime,webViewLink",
      supportsAllDrives: true,
    });

    if (!(uploaded.data.id && uploaded.data.name && uploaded.data.mimeType)) {
      return {
        success: false as const,
        error: "Google Drive did not return the uploaded file.",
      };
    }

    return {
      success: true as const,
      file: {
        id: uploaded.data.id,
        name: uploaded.data.name,
        kind: "file" as const,
        mimeType: uploaded.data.mimeType,
        size: uploaded.data.size ?? undefined,
        modifiedTime: uploaded.data.modifiedTime ?? undefined,
        webViewLink: uploaded.data.webViewLink ?? undefined,
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return {
      success: false as const,
      error: `Google Drive upload failed: ${message}`,
    };
  }
}

export async function uploadTreasurerPaymentInvoice({
  organizationFolderId,
  departmentName,
  transactionId,
  explanation,
  file,
}: {
  organizationFolderId: string;
  departmentName?: string;
  transactionId: string;
  explanation: string;
  file: File;
}) {
  const clients = await getDriveClients();
  if ("error" in clients) {
    return { success: false as const, error: clients.error };
  }
  try {
    const invoicesFolderId = await findOrCreateFolder({
      name: "Invoices",
      parentFolderId: organizationFolderId,
      drive: clients.drive,
    });
    const paymentInvoicesFolderId = await findOrCreateFolder({
      name: "Payment transactions",
      parentFolderId: invoicesFolderId,
      drive: clients.drive,
    });
    const destinationFolderId = departmentName
      ? await findOrCreateFolder({
          name: safeDriveName(departmentName),
          parentFolderId: paymentInvoicesFolderId,
          drive: clients.drive,
        })
      : paymentInvoicesFolderId;
    return uploadGoogleDriveFile({
      folderId: destinationFolderId,
      file,
      description: [
        `Payment transaction: ${transactionId}`,
        explanation.trim() ? `Explanation: ${explanation.trim()}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("Failed to upload treasurer payment invoice", error);
    return {
      success: false as const,
      error: `Payment invoice upload failed: ${message}`,
    };
  }
}

const PAYMENT_TRANSACTIONS_FOLDER_ID = "1tlI_5Riq4oUQ-lvTU0UMQBYPb1iAf5a9";
const BALANCES_FOLDER_ID = "1qIWABC32wvwT5J4oskHTINq37pAPUCc7";
const PAYMENT_MASTER_FILENAME = "Master File For Transactions";
const CSV_MIME_TYPE = "text/csv";
const UTF8_BOM_REGEX = /^\uFEFF/;
const XLSX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const BALANCE_CHART_COLORS = [
  { red: 0.27, green: 0.48, blue: 0.77 },
  { red: 0.14, green: 0.62, blue: 0.48 },
  { red: 0.87, green: 0.49, blue: 0.22 },
  { red: 0.53, green: 0.36, blue: 0.69 },
  { red: 0.76, green: 0.31, blue: 0.37 },
  { red: 0.23, green: 0.62, blue: 0.68 },
];

function normalizedPaymentHeader(value: string) {
  return value
    .replace(UTF8_BOM_REGEX, "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function paymentRowForHeaders(
  headers: string[],
  transaction: PaymentTransaction
) {
  return headers.map((header) => {
    switch (normalizedPaymentHeader(header)) {
      case "import id":
        return transaction.id;
      case "datum":
      case "date":
      case "rentedatum":
        return transaction.date;
      case "bedrag":
      case "amount":
        return transaction.amount.toFixed(2).replace(".", ",");
      case "tegenrekening iban/bban":
      case "counterparty iban":
        return transaction.counterpartyIban;
      case "naam tegenpartij":
      case "counterparty name":
        return transaction.counterparty;
      case "omschrijving-1":
      case "description-1":
      case "omschrijving":
      case "description":
        return transaction.description;
      case "betalingskenmerk":
      case "transactiereferentie":
      case "volgnr":
      case "reference":
        return transaction.reference;
      default:
        return "";
    }
  });
}

const DEFAULT_PAYMENT_HEADERS = [
  "Import ID",
  "Datum",
  "Bedrag",
  "Tegenrekening IBAN/BBAN",
  "Naam tegenpartij",
  "Omschrijving",
  "Betalingskenmerk",
];
const GOOGLE_SHEET_MIME_TYPE = "application/vnd.google-apps.spreadsheet";
const ESCAPE_SHEET_NAME_REGEX = /'/g;

type GoogleDriveClients = Exclude<
  Awaited<ReturnType<typeof getDriveClients>>,
  { error: string }
>;

interface PaymentMasterData {
  id?: string;
  mimeType?: string;
  sheetTitle?: string;
  headerChanged: boolean;
  headers: string[];
  rows: string[][];
  transactions: PaymentTransaction[];
}

async function loadPaymentMaster(
  clients: GoogleDriveClients
): Promise<PaymentMasterData> {
  const masterList = await clients.drive.files.list({
    q: `'${PAYMENT_TRANSACTIONS_FOLDER_ID}' in parents and name = '${PAYMENT_MASTER_FILENAME}' and trashed = false`,
    fields: "files(id,name,mimeType)",
    pageSize: 10,
    supportsAllDrives: true,
    includeItemsFromAllDrives: true,
  });
  const masterFile = masterList.data.files?.find((entry) => entry.id);
  const mimeType = masterFile?.mimeType ?? undefined;
  if (
    mimeType &&
    ![CSV_MIME_TYPE, "text/plain", GOOGLE_SHEET_MIME_TYPE].includes(mimeType)
  ) {
    throw new Error(
      "Master File For Transactions must be a CSV or Google Sheet to append payment rows."
    );
  }

  let headers = DEFAULT_PAYMENT_HEADERS;
  let rows: string[][] = [];
  let transactions: PaymentTransaction[] = [];
  let sheetTitle: string | undefined;
  if (mimeType === GOOGLE_SHEET_MIME_TYPE && masterFile?.id) {
    const sheet = await clients.sheets.spreadsheets.get({
      spreadsheetId: masterFile.id,
      fields: "sheets(properties(title,sheetId))",
    });
    sheetTitle = sheet.data.sheets?.[0]?.properties?.title ?? undefined;
    if (!sheetTitle) {
      throw new Error("The master spreadsheet does not contain a worksheet.");
    }
    const values = await clients.sheets.spreadsheets.values.get({
      spreadsheetId: masterFile.id,
      range: `'${sheetTitle.replace(ESCAPE_SHEET_NAME_REGEX, "''")}'!A:ZZ`,
    });
    const valuesRows = (values.data.values ?? []).map((row) =>
      row.map((value) => String(value ?? ""))
    );
    if (valuesRows.length) {
      headers = valuesRows[0];
      rows = valuesRows.slice(1);
      transactions = (await parsePaymentCsv(serializeCsv([headers, ...rows])))
        .transactions;
    }
  } else if (masterFile?.id) {
    const downloaded = await clients.drive.files.get(
      { fileId: masterFile.id, alt: "media", supportsAllDrives: true },
      { responseType: "arraybuffer" }
    );
    const masterCsv = Buffer.from(downloaded.data as ArrayBuffer).toString(
      "utf8"
    );
    if (masterCsv) {
      const parsedMaster = await parsePaymentCsv(masterCsv);
      headers = parsedMaster.headers;
      rows = parsedMaster.records.slice(1);
      transactions = parsedMaster.transactions;
    }
  }

  const headerChanged = !headers.some(
    (header) => normalizedPaymentHeader(header) === "import id"
  );
  if (headerChanged) {
    headers = [...headers, "Import ID"];
    rows = rows.map((row, index) => [...row, transactions[index]?.id ?? ""]);
  }
  return {
    id: masterFile?.id ?? undefined,
    mimeType,
    sheetTitle,
    headerChanged,
    headers,
    rows,
    transactions,
  };
}

async function savePaymentMaster(
  clients: GoogleDriveClients,
  master: PaymentMasterData,
  updatedRows: string[][],
  appendedRows: string[][]
) {
  if (master.mimeType === GOOGLE_SHEET_MIME_TYPE && master.id) {
    const sheetTitle = master.sheetTitle ?? "Sheet1";
    const escapedTitle = sheetTitle.replace(ESCAPE_SHEET_NAME_REGEX, "''");
    if (master.headerChanged || !master.rows.length) {
      await clients.sheets.spreadsheets.values.update({
        spreadsheetId: master.id,
        range: `'${escapedTitle}'!A1`,
        valueInputOption: "RAW",
        requestBody: {
          values: master.headerChanged
            ? [master.headers, ...master.rows]
            : [master.headers],
        },
      });
    }
    if (appendedRows.length) {
      await clients.sheets.spreadsheets.values.append({
        spreadsheetId: master.id,
        range: `'${escapedTitle}'!A:ZZ`,
        valueInputOption: "RAW",
        insertDataOption: "INSERT_ROWS",
        requestBody: { values: appendedRows },
      });
    }
    return;
  }

  const csv = serializeCsv([master.headers, ...updatedRows]);
  if (master.id) {
    await clients.drive.files.update({
      fileId: master.id,
      media: { mimeType: CSV_MIME_TYPE, body: Readable.from([csv]) },
      supportsAllDrives: true,
    });
    return;
  }
  await clients.drive.files.create({
    requestBody: {
      name: PAYMENT_MASTER_FILENAME,
      parents: [PAYMENT_TRANSACTIONS_FOLDER_ID],
      mimeType: CSV_MIME_TYPE,
    },
    media: { mimeType: CSV_MIME_TYPE, body: Readable.from([csv]) },
    fields: "id",
    supportsAllDrives: true,
  });
}

export async function importPaymentCsvToDrive({
  file,
  transactions,
}: {
  file: File;
  transactions: PaymentTransaction[];
}) {
  const clients = await getDriveClients();
  if ("error" in clients) {
    return { success: false as const, error: clients.error };
  }

  try {
    const master = await loadPaymentMaster(clients);
    const addedFilesFolderId = await findOrCreateFolder({
      name: "Added Files",
      parentFolderId: PAYMENT_TRANSACTIONS_FOLDER_ID,
      drive: clients.drive,
    });
    const uploadedFile = await clients.drive.files.create({
      requestBody: {
        name: file.name,
        parents: [addedFilesFolderId],
      },
      media: {
        mimeType: file.type || CSV_MIME_TYPE,
        body: Readable.from(Buffer.from(await file.arrayBuffer())),
      },
      fields: "id,name,webViewLink",
      supportsAllDrives: true,
    });

    const existingIds = new Set(master.transactions.map(({ id }) => id));
    const newTransactions = transactions.filter((transaction) => {
      if (existingIds.has(transaction.id)) {
        return false;
      }
      existingIds.add(transaction.id);
      return true;
    });
    const appendedRows = newTransactions.map((transaction) =>
      paymentRowForHeaders(master.headers, transaction)
    );
    await savePaymentMaster(
      clients,
      master,
      [...master.rows, ...appendedRows],
      appendedRows
    );
    return {
      success: true as const,
      newTransactionIds: newTransactions.map(({ id }) => id),
      masterAddedCount: newTransactions.length,
      uploadedFileUrl: uploadedFile.data.webViewLink ?? undefined,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("Failed to import treasurer payment CSV", error);
    return {
      success: false as const,
      error: `Payment CSV import failed: ${message}`,
    };
  }
}

export interface BalanceExportDepartment {
  name: string;
  rows: {
    date: string;
    counterparty: string;
    amount: number;
    department?: string;
    description: string;
    reference: string;
    items: { title: string; department: string; amount: number }[];
    attachmentLinks: { label: string; url: string }[];
  }[];
}

export interface BalanceExportCommittee {
  name: string;
  departments: BalanceExportDepartment[];
}

function sheetName(value: string, suffix = "") {
  const safe = value.replace(/[\\/?*[\]:]/g, " ").trim() || "Balance";
  return `${safe.slice(0, 31 - suffix.length)}${suffix}`;
}

function spreadsheetCell(value: string) {
  return value.replace(/"/g, '""');
}

export async function exportTreasurerBalanceToDrive({
  title,
  committees,
}: {
  title: string;
  committees: BalanceExportCommittee[];
}) {
  const clients = await getDriveClients();
  if ("error" in clients) {
    return { success: false as const, error: clients.error };
  }

  let spreadsheetId: string | undefined;
  try {
    const pages = committees.flatMap((committee, committeeIndex) => {
      const committeeSuffix =
        committees.length > 1 ? ` ${committeeIndex + 1}` : "";
      const summaryName = sheetName(committee.name, committeeSuffix);
      return [
        { name: summaryName, committee, department: null },
        ...committee.departments.map((department, departmentIndex) => ({
          name: sheetName(
            department.name,
            ` ${committeeIndex + 1}-${departmentIndex + 1}`
          ),
          committee,
          department,
        })),
      ];
    });
    if (pages.length === 0) {
      throw new Error("No committee data is available for this balance.");
    }
    const created = await clients.sheets.spreadsheets.create({
      requestBody: {
        properties: { title },
        sheets: pages.map((page, index) => ({
          properties: { sheetId: 1000 + index, title: page.name },
        })),
      },
    });
    spreadsheetId = created.data.spreadsheetId ?? undefined;
    if (!spreadsheetId) {
      throw new Error("Google Sheets did not return a new spreadsheet ID.");
    }

    const valueUpdates = pages.map((page) => {
      const sourceRows = page.department
        ? page.department.rows
        : page.committee.departments.flatMap((department) =>
            department.rows.map((row) => ({
              ...row,
              department: department.name,
            }))
          );
      sourceRows.sort((left, right) => left.date.localeCompare(right.date));
      const incomeTotal = sourceRows.reduce(
        (sum, row) => sum + Math.max(row.amount, 0),
        0
      );
      const outflowTotal = sourceRows.reduce(
        (sum, row) => sum + Math.max(-row.amount, 0),
        0
      );
      const attachmentColumnCount = Math.max(
        0,
        ...sourceRows.map((row) => row.attachmentLinks.length)
      );
      const rows: (string | number)[][] = [
        [page.department?.name ?? page.committee.name],
        [`Statement period: ${title}`],
        [],
        ["Total income", incomeTotal],
        ["Total outflow", outflowTotal],
        ["Net movement", incomeTotal - outflowTotal],
        [],
        [
          "Date",
          "Counterparty",
          "Department",
          "Transaction",
          "Income",
          "Outflow",
          "Description",
          "Reference",
          "Coupled items",
          ...Array.from(
            { length: attachmentColumnCount },
            (_, index) => `Attachment ${index + 1}`
          ),
        ],
        ...sourceRows.map((row) => [
          row.date,
          row.counterparty,
          page.department?.name ?? row.department ?? "Unassigned",
          row.amount,
          Math.max(row.amount, 0),
          Math.max(-row.amount, 0),
          row.description,
          row.reference,
          row.items.map((item) => item.title).join(", "),
          ...row.attachmentLinks.map(
            ({ label, url }) =>
              `=HYPERLINK("${spreadsheetCell(url)}","${spreadsheetCell(label)}")`
          ),
        ]),
      ];
      const headerRowIndex = 7;
      const totalRowIndex = rows.length;
      rows.push([
        "TOTAL",
        "",
        "",
        incomeTotal - outflowTotal,
        incomeTotal,
        outflowTotal,
      ]);
      const transactionTableEndRowIndex = rows.length;
      rows.push([]);
      rows.push(["Net movement by date"]);
      const flowStartRow = rows.length;
      const departmentNames = page.department
        ? [page.department.name]
        : Array.from(
            new Set(sourceRows.map((row) => row.department ?? "Unassigned"))
          );
      const dailyTotals = new Map<string, Map<string, number>>();
      for (const row of sourceRows) {
        const departmentName = row.department ?? "Unassigned";
        const total = dailyTotals.get(row.date) ?? new Map<string, number>();
        total.set(
          departmentName,
          (total.get(departmentName) ?? 0) + row.amount
        );
        dailyTotals.set(row.date, total);
      }
      const flowRows = [
        ["Date", ...departmentNames],
        ...Array.from(dailyTotals.entries())
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([date, total]) => [
            date,
            ...departmentNames.map((name) => total.get(name) ?? 0),
          ]),
      ];
      rows.push(...flowRows);
      rows.push([]);
      rows.push(["Income and outflow mix"]);
      const pieStartRow = rows.length;
      const pieRows = [
        ["Flow", "Value"],
        [
          "Income",
          sourceRows.reduce((sum, row) => sum + Math.max(row.amount, 0), 0),
        ],
        [
          "Outflow",
          sourceRows.reduce((sum, row) => sum + Math.max(-row.amount, 0), 0),
        ],
      ];
      rows.push(...pieRows);
      return {
        range: `'${page.name.replace(/'/g, "''")}'!A1`,
        values: rows,
        sheetId: 1000 + pages.indexOf(page),
        flowColumnCount: departmentNames.length,
        flowStartRow,
        flowEndRow: flowStartRow + flowRows.length,
        pieStartRow,
        pieEndRow: pieStartRow + pieRows.length,
        headerRowIndex,
        totalRowIndex,
        transactionTableEndRowIndex,
        columnCount: 9 + attachmentColumnCount,
      };
    });
    await clients.sheets.spreadsheets.values.batchUpdate({
      spreadsheetId,
      requestBody: {
        valueInputOption: "USER_ENTERED",
        data: valueUpdates.map(({ range, values }) => ({ range, values })),
      },
    });

    const chartRequests = valueUpdates.flatMap((page) => [
      {
        addChart: {
          chart: {
            spec: {
              title: "Income and outflow over time",
              basicChart: {
                chartType: "LINE",
                legendPosition: "BOTTOM_LEGEND",
                headerCount: 1,
                domains: [
                  {
                    domain: {
                      sourceRange: {
                        sources: [
                          {
                            sheetId: page.sheetId,
                            startRowIndex: page.flowStartRow,
                            endRowIndex: page.flowEndRow,
                            startColumnIndex: 0,
                            endColumnIndex: 1,
                          },
                        ],
                      },
                    },
                  },
                ],
                series: Array.from(
                  { length: page.flowColumnCount },
                  (_, index) => index + 1
                ).map((column, index) => ({
                  series: {
                    sourceRange: {
                      sources: [
                        {
                          sheetId: page.sheetId,
                          startRowIndex: page.flowStartRow,
                          endRowIndex: page.flowEndRow,
                          startColumnIndex: column,
                          endColumnIndex: column + 1,
                        },
                      ],
                    },
                  },
                  color:
                    BALANCE_CHART_COLORS[index % BALANCE_CHART_COLORS.length],
                  targetAxis: "LEFT_AXIS",
                })),
              },
            },
            position: {
              overlayPosition: {
                anchorCell: {
                  sheetId: page.sheetId,
                  rowIndex: 0,
                  columnIndex: 11,
                },
                widthPixels: 640,
                heightPixels: 360,
              },
            },
          },
        },
      },
      {
        addChart: {
          chart: {
            spec: {
              title: "Income and outflow",
              pieChart: {
                legendPosition: "RIGHT_LEGEND",
                threeDimensional: false,
                domain: {
                  sourceRange: {
                    sources: [
                      {
                        sheetId: page.sheetId,
                        startRowIndex: page.pieStartRow,
                        endRowIndex: page.pieEndRow,
                        startColumnIndex: 0,
                        endColumnIndex: 1,
                      },
                    ],
                  },
                },
                series: {
                  sourceRange: {
                    sources: [
                      {
                        sheetId: page.sheetId,
                        startRowIndex: page.pieStartRow,
                        endRowIndex: page.pieEndRow,
                        startColumnIndex: 1,
                        endColumnIndex: 2,
                      },
                    ],
                  },
                },
              },
            },
            position: {
              overlayPosition: {
                anchorCell: {
                  sheetId: page.sheetId,
                  rowIndex: 20,
                  columnIndex: 11,
                },
                widthPixels: 480,
                heightPixels: 320,
              },
            },
          },
        },
      },
    ]);
    const formattingRequests = valueUpdates.flatMap((page) => [
      {
        repeatCell: {
          range: {
            sheetId: page.sheetId,
            startRowIndex: 0,
            endRowIndex: 1,
            startColumnIndex: 0,
            endColumnIndex: page.columnCount,
          },
          cell: {
            userEnteredFormat: {
              backgroundColor: { red: 0.1, green: 0.16, blue: 0.25 },
              textFormat: {
                foregroundColor: { red: 1, green: 1, blue: 1 },
                fontSize: 16,
                bold: true,
              },
              verticalAlignment: "MIDDLE",
            },
          },
          fields: "userEnteredFormat",
        },
      },
      {
        repeatCell: {
          range: {
            sheetId: page.sheetId,
            startRowIndex: 1,
            endRowIndex: 2,
            startColumnIndex: 0,
            endColumnIndex: page.columnCount,
          },
          cell: {
            userEnteredFormat: {
              textFormat: {
                foregroundColor: { red: 0.36, green: 0.42, blue: 0.5 },
                italic: true,
                fontSize: 10,
              },
            },
          },
          fields: "userEnteredFormat",
        },
      },
      {
        repeatCell: {
          range: {
            sheetId: page.sheetId,
            startRowIndex: page.headerRowIndex,
            endRowIndex: page.headerRowIndex + 1,
            startColumnIndex: 0,
            endColumnIndex: page.columnCount,
          },
          cell: {
            userEnteredFormat: {
              backgroundColor: { red: 0.15, green: 0.27, blue: 0.4 },
              textFormat: {
                foregroundColor: { red: 1, green: 1, blue: 1 },
                bold: true,
              },
              wrapStrategy: "WRAP",
              verticalAlignment: "MIDDLE",
            },
          },
          fields: "userEnteredFormat",
        },
      },
      {
        repeatCell: {
          range: {
            sheetId: page.sheetId,
            startRowIndex: page.totalRowIndex,
            endRowIndex: page.totalRowIndex + 1,
            startColumnIndex: 0,
            endColumnIndex: page.columnCount,
          },
          cell: {
            userEnteredFormat: {
              backgroundColor: { red: 0.9, green: 0.93, blue: 0.96 },
              textFormat: {
                bold: true,
                foregroundColor: { red: 0.1, green: 0.16, blue: 0.25 },
              },
              borders: {
                top: {
                  style: "SOLID_MEDIUM",
                  color: { red: 0.27, green: 0.38, blue: 0.52 },
                },
              },
            },
          },
          fields: "userEnteredFormat",
        },
      },
      {
        repeatCell: {
          range: {
            sheetId: page.sheetId,
            startRowIndex: 3,
            endRowIndex: 6,
            startColumnIndex: 1,
            endColumnIndex: 2,
          },
          cell: {
            userEnteredFormat: {
              numberFormat: {
                type: "CURRENCY",
                pattern: "€#,##0.00;[Red](€#,##0.00)",
              },
              textFormat: { bold: true },
            },
          },
          fields: "userEnteredFormat.numberFormat,userEnteredFormat.textFormat",
        },
      },
      {
        repeatCell: {
          range: {
            sheetId: page.sheetId,
            startRowIndex: page.headerRowIndex + 1,
            endRowIndex: page.transactionTableEndRowIndex,
            startColumnIndex: 3,
            endColumnIndex: 6,
          },
          cell: {
            userEnteredFormat: {
              numberFormat: {
                type: "CURRENCY",
                pattern: "€#,##0.00;[Red](€#,##0.00)",
              },
            },
          },
          fields: "userEnteredFormat.numberFormat",
        },
      },
      {
        updateSheetProperties: {
          properties: {
            sheetId: page.sheetId,
            gridProperties: { frozenRowCount: page.headerRowIndex + 1 },
          },
          fields: "gridProperties.frozenRowCount",
        },
      },
      {
        autoResizeDimensions: {
          dimensions: {
            sheetId: page.sheetId,
            dimension: "COLUMNS",
            startIndex: 0,
            endIndex: page.columnCount,
          },
        },
      },
    ]);
    await clients.sheets.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: { requests: [...formattingRequests, ...chartRequests] },
    });

    const exported = await clients.drive.files.export(
      { fileId: spreadsheetId, mimeType: XLSX_MIME_TYPE },
      { responseType: "arraybuffer" }
    );
    const uploaded = await clients.drive.files.create({
      requestBody: {
        name: `${title}.xlsx`,
        mimeType: XLSX_MIME_TYPE,
        parents: [BALANCES_FOLDER_ID],
      },
      media: {
        mimeType: XLSX_MIME_TYPE,
        body: Readable.from(Buffer.from(exported.data as ArrayBuffer)),
      },
      fields: "id,name,webViewLink",
      supportsAllDrives: true,
    });
    await clients.drive.files.delete({
      fileId: spreadsheetId,
      supportsAllDrives: true,
    });
    return {
      success: true as const,
      file: {
        id: uploaded.data.id,
        name: uploaded.data.name,
        url: uploaded.data.webViewLink,
      },
    };
  } catch (error) {
    if (spreadsheetId) {
      await clients.drive.files
        .delete({
          fileId: spreadsheetId,
          supportsAllDrives: true,
        })
        .catch((cleanupError: unknown) => {
          console.error(
            "Failed to remove temporary balance spreadsheet",
            cleanupError
          );
        });
    }
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("Failed to export treasurer balance", error);
    return {
      success: false as const,
      error: `Balance export failed: ${message}`,
    };
  }
}

export async function isGoogleDriveDescendant({
  folderId,
  ancestorFolderId,
}: {
  folderId: string;
  ancestorFolderId: string;
}) {
  const clients = await getDriveClients();
  if ("error" in clients) {
    return { success: false as const, error: clients.error };
  }

  try {
    let currentId: string | undefined = folderId;
    const visited = new Set<string>();
    while (currentId && !visited.has(currentId)) {
      if (currentId === ancestorFolderId) {
        return { success: true as const, isDescendant: true };
      }
      visited.add(currentId);
      const response: { data: { parents?: string[] | null } } =
        await clients.drive.files.get({
          fileId: currentId,
          fields: "parents",
          supportsAllDrives: true,
        });
      currentId = response.data.parents?.[0];
    }
    return { success: true as const, isDescendant: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return {
      success: false as const,
      error: `Failed to verify Google Drive folder access: ${message}`,
    };
  }
}

async function createFolder({
  name,
  parentFolderId,
  drive,
}: {
  name: string;
  parentFolderId: string;
  drive: DriveClient;
}) {
  const folder = await drive.files.create({
    requestBody: {
      name,
      mimeType: "application/vnd.google-apps.folder",
      parents: [parentFolderId],
    },
    supportsAllDrives: true,
    fields: "id,webViewLink",
  });

  return folder.data;
}

async function findOrCreateFolder({
  name,
  parentFolderId,
  drive,
}: {
  name: string;
  parentFolderId: string;
  drive: DriveClient;
}) {
  const existing = await drive.files.list({
    q: `'${parentFolderId}' in parents and name = '${name.replace(/'/g, "\\'")}' and mimeType = '${FOLDER_MIME_TYPE}' and trashed = false`,
    fields: "files(id)",
    pageSize: 1,
    supportsAllDrives: true,
    includeItemsFromAllDrives: true,
  });
  const id = existing.data.files?.[0]?.id;
  if (id) {
    return id;
  }

  const created = await createFolder({ name, parentFolderId, drive });
  if (!created.id) {
    throw new Error("Google Drive did not return the new folder ID.");
  }
  return created.id;
}

function safeDriveName(value: string) {
  return (
    value
      .trim()
      .replace(/[\\/:*?"<>|]/g, "-")
      .slice(0, 200) || "Untitled"
  );
}

export async function createOrderRequestFolder({
  organizationFolderId,
  orderTitle,
  orderedDate,
  itemLink,
}: {
  organizationFolderId: string;
  orderTitle: string;
  orderedDate: Date;
  itemLink: string;
}) {
  const clients = await getDriveClients();
  if ("error" in clients) {
    return { success: false as const, error: clients.error };
  }

  try {
    const invoicesFolderId = await findOrCreateFolder({
      name: "Invoices",
      parentFolderId: organizationFolderId,
      drive: clients.drive,
    });
    const orderFolderId = await findOrCreateFolder({
      name: `${safeDriveName(orderTitle)} ${orderedDate.toISOString().slice(0, 10)}`,
      parentFolderId: invoicesFolderId,
      drive: clients.drive,
    });
    const folderId = await findOrCreateFolder({
      name: safeDriveName(itemLink),
      parentFolderId: orderFolderId,
      drive: clients.drive,
    });
    return { success: true as const, folderId };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return {
      success: false as const,
      error: `Order folder creation failed: ${message}`,
    };
  }
}

export async function uploadOrderRequestAttachment({
  organizationFolderId,
  orderTitle,
  orderedDate,
  itemLink,
  file,
}: {
  organizationFolderId: string;
  orderTitle: string;
  orderedDate: Date;
  itemLink: string;
  file: File;
}) {
  const folder = await createOrderRequestFolder({
    organizationFolderId,
    orderTitle,
    orderedDate,
    itemLink,
  });
  if (!folder.success) {
    return folder;
  }
  return uploadGoogleDriveFile({ folderId: folder.folderId, file });
}

export async function replaceOrderRequestPhoto({
  organizationFolderId,
  orderTitle,
  orderedDate,
  itemLink,
  file,
}: {
  organizationFolderId: string;
  orderTitle: string;
  orderedDate: Date;
  itemLink: string;
  file: File;
}) {
  const clients = await getDriveClients();
  if ("error" in clients) {
    return { success: false as const, error: clients.error };
  }

  const folder = await createOrderRequestFolder({
    organizationFolderId,
    orderTitle,
    orderedDate,
    itemLink,
  });
  if (!folder.success) {
    return folder;
  }

  try {
    const existing = await clients.drive.files.list({
      q: `'${folder.folderId}' in parents and trashed = false`,
      fields: "files(id,mimeType)",
      pageSize: 100,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });
    await Promise.all(
      (existing.data.files ?? [])
        .filter((entry) => entry.id && entry.mimeType?.startsWith("image/"))
        .map((entry) =>
          clients.drive.files.delete({
            fileId: entry.id as string,
            supportsAllDrives: true,
          })
        )
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return {
      success: false as const,
      error: `Existing photo replacement failed: ${message}`,
    };
  }

  return uploadGoogleDriveFile({ folderId: folder.folderId, file });
}

export async function uploadReimbursementAttachment({
  organizationFolderId,
  orderName,
  file,
}: {
  organizationFolderId: string;
  orderName: string;
  file: File;
}) {
  const clients = await getDriveClients();
  if ("error" in clients) {
    return { success: false as const, error: clients.error };
  }
  try {
    const reimbursementsFolderId = await findOrCreateFolder({
      name: "Reimbursements",
      parentFolderId: organizationFolderId,
      drive: clients.drive,
    });
    const orderFolderId = await findOrCreateFolder({
      name: safeDriveName(orderName),
      parentFolderId: reimbursementsFolderId,
      drive: clients.drive,
    });
    return uploadGoogleDriveFile({ folderId: orderFolderId, file });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return {
      success: false as const,
      error: `Reimbursement folder creation failed: ${message}`,
    };
  }
}

export async function uploadTodoAttachments({
  organizationFolderId,
  todoTitle,
  createdAt,
  files,
}: {
  organizationFolderId: string;
  todoTitle: string;
  createdAt: Date;
  files: File[];
}) {
  const clients = await getDriveClients();
  if ("error" in clients) {
    return { success: false as const, error: clients.error };
  }

  try {
    const todoRootId = await findOrCreateFolder({
      name: "Todo",
      parentFolderId: organizationFolderId,
      drive: clients.drive,
    });
    const safeTitle = todoTitle.trim().replace(/[\\/:*?"<>|]/g, "-");
    const todoFolderId = await findOrCreateFolder({
      name: `${safeTitle} ${createdAt.toISOString().slice(0, 10)}`,
      parentFolderId: todoRootId,
      drive: clients.drive,
    });
    const uploaded = await Promise.all(
      files.map((file) =>
        uploadGoogleDriveFile({ folderId: todoFolderId, file })
      )
    );
    const failed = uploaded.find((result) => !result.success);
    if (failed && !failed.success) {
      return failed;
    }
    return {
      success: true as const,
      files: uploaded.flatMap((result) =>
        result.success ? [result.file] : []
      ),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return {
      success: false as const,
      error: `Todo attachment upload failed: ${message}`,
    };
  }
}

const ORGANIZATION_SUBFOLDER_NAMES = [
  "Strikes",
  "Meetings",
  "Items",
  "Invoices",
  "Reimbursements",
] as const;

export async function createOrganizationDriveFolders({
  name,
}: {
  name: string;
}) {
  const clients = await getDriveClients();

  if ("error" in clients) {
    return { success: false as const, error: clients.error };
  }

  const { drive } = clients;

  try {
    const rootFolder = await createFolder({
      name,
      parentFolderId: rootDriveFolderId,
      drive,
    });

    if (!rootFolder.id) {
      return {
        success: false as const,
        error:
          "Google Drive created the organization folder without an ID. Please check the folder permissions and API access.",
      };
    }

    const subfolderIds = new Map<string, string>();

    for (const subfolderName of ORGANIZATION_SUBFOLDER_NAMES) {
      const subfolder = await createFolder({
        name: subfolderName,
        parentFolderId: rootFolder.id,
        drive,
      });

      if (subfolder.id) {
        subfolderIds.set(subfolderName, subfolder.id);
      }
    }

    return {
      success: true as const,
      folderId: rootFolder.id,
      meetingsFolderId: subfolderIds.get("Meetings"),
    };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown Google Drive error";

    console.error("Failed to create Google Drive folders for organization", {
      message,
      name,
      error,
    });

    return {
      success: false as const,
      error: `Google Drive folder creation failed. Check that the service account has access to the shared root folder. Details: ${message}`,
    };
  }
}

export async function createMeetingFolder({
  title,
  parentFolderId,
}: {
  title: string;
  parentFolderId: string;
}) {
  const clients = await getDriveClients();

  if ("error" in clients) {
    return { success: false as const, error: clients.error };
  }

  const { drive } = clients;

  try {
    const folder = await createFolder({
      name: `${title} ${new Date().toISOString()}`,
      parentFolderId,
      drive,
    });

    if (!folder.id) {
      return {
        success: false as const,
        error:
          "Google Drive created the meeting folder without an ID. Please check the folder permissions and API access.",
      };
    }

    return {
      success: true as const,
      id: folder.id,
      url: folder.webViewLink ?? undefined,
    };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown Google Drive error";

    console.error("Failed to create Google Drive folder for meeting", {
      message,
      parentFolderId,
      error,
    });

    return {
      success: false as const,
      error: `Google Drive meeting folder creation failed. Details: ${message}`,
    };
  }
}

export async function createMeetingDocument({
  title,
  description,
  parentFolderId,
}: {
  title: string;
  description: string;
  parentFolderId?: string;
}) {
  const clients = await getDriveClients();

  if ("error" in clients) {
    return { success: false as const, error: clients.error };
  }

  const { drive, docs } = clients;

  try {
    const file = await drive.files.create({
      requestBody: {
        name: title,
        mimeType: "application/vnd.google-apps.document",
        parents: [parentFolderId || rootDriveFolderId],
      },
      supportsAllDrives: true,
      fields: "id,webViewLink",
    });

    const docId = file.data.id;

    if (!docId) {
      return {
        success: false as const,
        error:
          "Google Drive created the file response without an ID. Please check the folder permissions and API access.",
      };
    }

    await docs.documents.batchUpdate({
      documentId: docId,
      requestBody: {
        requests: [
          {
            insertText: {
              location: { index: 1 },
              text: `${description}\n`,
            },
          },
        ],
      },
    });

    return {
      success: true as const,
      id: docId,
      url: file.data.webViewLink ?? undefined,
    };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown Google Drive error";

    const hint =
      "Google Drive document creation failed. Check that the service account has Editor access to the shared folder and that the folder ID is valid.";

    console.error("Failed to create Google Doc for agenda meeting", {
      message,
      folderId: parentFolderId || rootDriveFolderId,
      error,
    });

    return {
      success: false as const,
      error: `${hint} Details: ${message}`,
    };
  }
}
