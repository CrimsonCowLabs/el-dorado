// pdf-parse doesn't publish types, and its package root (index.js) has a
// debug-mode side effect when required from an ESM import (see houseClerk.ts
// for why this module imports lib/pdf-parse.js directly instead). This
// declares just the bit of its shape this codebase actually calls.
declare module "pdf-parse/lib/pdf-parse.js" {
  type PdfParseResult = {
    text: string;
    numpages: number;
    numrender: number;
    info: unknown;
    metadata: unknown;
    version: string | null;
  };

  type PdfParseOptions = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    pagerender?: (pageData: any) => Promise<string>;
    max?: number;
    version?: string;
  };

  export default function pdfParse(dataBuffer: Buffer, options?: PdfParseOptions): Promise<PdfParseResult>;
}
