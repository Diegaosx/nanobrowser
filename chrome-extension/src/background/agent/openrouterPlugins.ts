/**
 * OpenRouter plugin configuration for document parsing.
 *
 * OpenRouter only parses a `file` content part when the request body carries a
 * `plugins` entry describing which engine to use. The engine choice is a cost
 * decision, so it is always stated explicitly: when omitted, OpenRouter falls
 * back to `native` and then to `mistral-ocr`, which is billed per page.
 */

/** PDF parsing engines offered by OpenRouter's file-parser plugin. */
export type PdfEngine =
  /** The model reads the PDF directly. Billed as input tokens. Gemini supports it. */
  | 'native'
  /** PDF converted to markdown by Cloudflare. Free, and the fallback for models without file support. */
  | 'cloudflare-ai'
  /** OCR for scanned PDFs. Billed at $2 per 1000 pages, and caps at 8 images per PDF. */
  | 'mistral-ocr';

export interface OpenRouterFileParserPlugin {
  id: 'file-parser';
  pdf: { engine: PdfEngine };
}

/** Default engine: the model reads the document itself, no extra parsing bill. */
export const DEFAULT_PDF_ENGINE: PdfEngine = 'native';

/**
 * Build the `plugins` array that enables PDF parsing.
 *
 * @param engine - Parsing engine, defaulting to `native`.
 * @returns A plugins array suitable for spreading into the request body.
 */
export function buildFileParserPlugins(engine: PdfEngine = DEFAULT_PDF_ENGINE): OpenRouterFileParserPlugin[] {
  return [{ id: 'file-parser', pdf: { engine } }];
}
