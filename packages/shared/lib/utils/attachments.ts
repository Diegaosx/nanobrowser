/**
 * Shared contract for chat attachments.
 *
 * Text attachments keep travelling inside the task string (they are flattened
 * into `<nano_attached_files>` by the side panel). Binary attachments (images,
 * PDFs) cannot be flattened, so they travel on a parallel channel as structured
 * objects and are turned into multimodal content parts by the background.
 */

/** How an attachment must be handed to the model. */
export type AttachmentKind = 'text' | 'image' | 'pdf';

/** Maximum size accepted for a single text attachment (unchanged legacy limit). */
export const MAX_TEXT_ATTACHMENT_BYTES = 1024 * 1024;

/** Maximum size accepted for a single binary attachment. */
export const MAX_BINARY_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** Image MIME types the multimodal path accepts. */
export const SUPPORTED_IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

/** The single PDF MIME type the multimodal path accepts. */
export const PDF_MIME_TYPE = 'application/pdf';

/** File extension -> kind + canonical MIME type. Drives both the picker and validation. */
export const ATTACHMENT_TYPES_BY_EXTENSION: Readonly<Record<string, { kind: AttachmentKind; mimeType: string }>> = {
  // text
  '.txt': { kind: 'text', mimeType: 'text/plain' },
  '.md': { kind: 'text', mimeType: 'text/markdown' },
  '.markdown': { kind: 'text', mimeType: 'text/markdown' },
  '.json': { kind: 'text', mimeType: 'application/json' },
  '.csv': { kind: 'text', mimeType: 'text/csv' },
  '.log': { kind: 'text', mimeType: 'text/plain' },
  '.xml': { kind: 'text', mimeType: 'application/xml' },
  '.yaml': { kind: 'text', mimeType: 'application/yaml' },
  '.yml': { kind: 'text', mimeType: 'application/yaml' },
  // image
  '.png': { kind: 'image', mimeType: 'image/png' },
  '.jpg': { kind: 'image', mimeType: 'image/jpeg' },
  '.jpeg': { kind: 'image', mimeType: 'image/jpeg' },
  '.webp': { kind: 'image', mimeType: 'image/webp' },
  // document
  '.pdf': { kind: 'pdf', mimeType: PDF_MIME_TYPE },
};

/** `accept` value for the file picker, derived from the table above. */
export const ATTACHMENT_ACCEPT_ATTRIBUTE = Object.keys(ATTACHMENT_TYPES_BY_EXTENSION).join(',');

/**
 * An attachment as it crosses the side panel -> background boundary.
 *
 * Exactly one payload field is populated: `content` for text, `dataUrl` for
 * binary kinds. Everything here is user-supplied and must be treated as
 * untrusted by consumers.
 */
export interface Attachment {
  /** Original file name, used for display and for the model-facing manifest. */
  name: string;
  kind: AttachmentKind;
  /** Canonical MIME type resolved from the extension, not from the browser. */
  mimeType: string;
  /** Decoded UTF-8 text. Only set when `kind === 'text'`. */
  content?: string;
  /** `data:<mimeType>;base64,<payload>`. Only set for binary kinds. */
  dataUrl?: string;
  /** Byte size of the original file, used for limit reporting. */
  size: number;
}

/** An attachment guaranteed to carry a binary payload. */
export type BinaryAttachment = Attachment & { dataUrl: string };

/** Look up the kind/MIME pair for a file name, or null when unsupported. */
export function resolveAttachmentType(fileName: string): { kind: AttachmentKind; mimeType: string } | null {
  const lastDot = fileName.lastIndexOf('.');
  if (lastDot === -1) return null;
  const ext = fileName.slice(lastDot).toLowerCase();
  return ATTACHMENT_TYPES_BY_EXTENSION[ext] ?? null;
}

/** True when the attachment must travel as a multimodal content part. */
export function isBinaryAttachment(attachment: Attachment): attachment is BinaryAttachment {
  return attachment.kind !== 'text' && typeof attachment.dataUrl === 'string' && attachment.dataUrl.length > 0;
}

/** Size ceiling that applies to a given kind. */
export function maxBytesForKind(kind: AttachmentKind): number {
  return kind === 'text' ? MAX_TEXT_ATTACHMENT_BYTES : MAX_BINARY_ATTACHMENT_BYTES;
}

/**
 * Cheap check for whether a URL points at a PDF.
 *
 * URL-only on purpose: this runs on every agent state build, so a HEAD request
 * to read the content type would cost more than it is worth. Covers the common
 * case of a link whose path ends in .pdf.
 *
 * @param url - The URL to inspect.
 * @returns True when the URL is very likely a PDF.
 */
export function isLikelyPdfUrl(url: string): boolean {
  if (!url) return false;
  try {
    return new URL(url).pathname.toLowerCase().endsWith('.pdf');
  } catch {
    return false;
  }
}
