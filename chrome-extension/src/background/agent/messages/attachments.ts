import type { MessageContentComplex } from '@langchain/core/messages';
import {
  type Attachment,
  type BinaryAttachment,
  isBinaryAttachment,
  maxBytesForKind,
  PDF_MIME_TYPE,
  SUPPORTED_IMAGE_MIME_TYPES,
} from '@extension/shared/lib/utils/attachments';
import { wrapAttachments } from './utils';
import { createLogger } from '@src/background/log';

const logger = createLogger('Attachments');

/** Hard ceiling on how many binary attachments a single message may carry. */
export const MAX_BINARY_ATTACHMENTS_PER_MESSAGE = 8;

/** MIME types accepted on the binary path. */
const ALLOWED_BINARY_MIME_TYPES: ReadonlySet<string> = new Set<string>([...SUPPORTED_IMAGE_MIME_TYPES, PDF_MIME_TYPE]);

/**
 * `data:<mime>;base64,<payload>` with a strict base64 payload.
 *
 * The payload charset is pinned so a crafted attachment cannot smuggle quotes,
 * whitespace or a second URL into the string we hand to the provider.
 */
const DATA_URL_PATTERN =
  /^data:([a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*);base64,([A-Za-z0-9+/]+={0,2})$/i;

/** Decoded byte length of a base64 payload, without decoding it. */
function base64ByteLength(payload: string): number {
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
  return (payload.length * 3) / 4 - padding;
}

/**
 * Validate one untrusted attachment coming off the side-panel port.
 *
 * Everything is re-derived from the payload itself: the MIME type advertised by
 * the sender is discarded in favour of the one embedded in the data URL, so a
 * renamed or mislabelled file cannot reach the provider under a type we did not
 * approve.
 *
 * @returns The normalised attachment, or null when it must be dropped.
 */
function validateAttachment(raw: unknown): Attachment | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const candidate = raw as Record<string, unknown>;

  const name = typeof candidate.name === 'string' ? candidate.name.slice(0, 255) : '';
  const kind = candidate.kind;
  if (kind !== 'text' && kind !== 'image' && kind !== 'pdf') {
    logger.warning(`Dropping attachment "${name}": unknown kind`);
    return null;
  }

  if (kind === 'text') {
    if (typeof candidate.content !== 'string') return null;
    const size = candidate.content.length;
    if (size > maxBytesForKind('text')) {
      logger.warning(`Dropping text attachment "${name}": ${size} bytes exceeds limit`);
      return null;
    }
    return { name, kind, mimeType: 'text/plain', content: candidate.content, size };
  }

  if (typeof candidate.dataUrl !== 'string') {
    logger.warning(`Dropping attachment "${name}": missing data URL`);
    return null;
  }

  const match = DATA_URL_PATTERN.exec(candidate.dataUrl);
  if (!match) {
    logger.warning(`Dropping attachment "${name}": malformed data URL`);
    return null;
  }

  const mimeType = match[1].toLowerCase();
  if (!ALLOWED_BINARY_MIME_TYPES.has(mimeType)) {
    logger.warning(`Dropping attachment "${name}": unsupported MIME type ${mimeType}`);
    return null;
  }

  // The kind decides which content part we emit, so it must agree with the
  // payload. Otherwise a PDF could be smuggled in as an image_url, or vice versa.
  const expectedKind = mimeType === PDF_MIME_TYPE ? 'pdf' : 'image';
  if (kind !== expectedKind) {
    logger.warning(`Dropping attachment "${name}": kind "${kind}" does not match payload ${mimeType}`);
    return null;
  }

  const size = base64ByteLength(match[2]);
  if (size > maxBytesForKind(kind)) {
    logger.warning(`Dropping attachment "${name}": ${size} bytes exceeds limit`);
    return null;
  }

  return { name, kind, mimeType, dataUrl: candidate.dataUrl, size };
}

/**
 * Normalise the `attachments` field of an inbound port message.
 *
 * Malformed entries are dropped rather than throwing, so one bad attachment
 * never costs the user the whole task.
 */
export function sanitizeIncomingAttachments(raw: unknown): Attachment[] {
  if (!Array.isArray(raw)) return [];

  const validated: Attachment[] = [];
  let binaryCount = 0;

  for (const entry of raw) {
    const attachment = validateAttachment(entry);
    if (!attachment) continue;

    if (isBinaryAttachment(attachment)) {
      if (binaryCount >= MAX_BINARY_ATTACHMENTS_PER_MESSAGE) {
        logger.warning(`Dropping attachment "${attachment.name}": more than ${MAX_BINARY_ATTACHMENTS_PER_MESSAGE}`);
        continue;
      }
      binaryCount += 1;
    }
    validated.push(attachment);
  }

  return validated;
}

/** Human-readable size for the model-facing manifest. */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Build the untrusted text block that announces binary attachments to the model.
 *
 * Binary payloads cannot be sanitized the way text can, so the manifest carries
 * the same `<nano_attached_files>` + untrusted-content framing used for text
 * attachments. The file names are attacker-influenced and are filtered by
 * `wrapAttachments`.
 *
 * @param attachments - The binary attachments that follow this block.
 * @returns A wrapped, filtered manifest, or an empty string when there is nothing to announce.
 */
export function buildBinaryAttachmentManifest(attachments: BinaryAttachment[]): string {
  if (attachments.length === 0) return '';

  const entries = attachments
    .map(
      (attachment, index) =>
        `[${index + 1}] ${attachment.name} (${attachment.mimeType}, ${formatBytes(attachment.size)})`,
    )
    .join('\n');

  const preamble =
    attachments.length === 1
      ? 'The user attached the following file, provided after this block:'
      : `The user attached the following ${attachments.length} files, provided after this block in the order listed:`;

  return wrapAttachments(`${preamble}\n${entries}`);
}

/**
 * Convert binary attachments into provider content parts.
 *
 * Callers must place these after the text part: OpenRouter explicitly
 * recommends text-then-media ordering for multimodal messages.
 *
 * PDFs use OpenRouter's `file` part. LangChain passes unknown part types
 * through untouched (`_convertMessagesToOpenAIParams` only rewrites blocks that
 * carry a `source_type`), so the part reaches the request body verbatim.
 *
 * @param attachments - Validated binary attachments.
 * @returns Content parts in the same order as the manifest.
 */
export function buildBinaryAttachmentContentParts(attachments: BinaryAttachment[]): MessageContentComplex[] {
  const parts: MessageContentComplex[] = [];

  for (const attachment of attachments) {
    if (attachment.kind === 'image') {
      parts.push({ type: 'image_url', image_url: { url: attachment.dataUrl } });
    } else if (attachment.kind === 'pdf') {
      parts.push({ type: 'file', file: { filename: attachment.name, file_data: attachment.dataUrl } });
    } else {
      logger.warning(`No content part builder for attachment kind "${attachment.kind}", skipping`);
    }
  }

  return parts;
}

/** True when any attachment needs OpenRouter's file-parser plugin. */
export function hasPdfAttachment(attachments: Attachment[]): boolean {
  return attachments.some(attachment => attachment.kind === 'pdf' && isBinaryAttachment(attachment));
}

/**
 * Render structured text attachments into one wrapped, filtered block.
 *
 * Used for text that reached us as a structured attachment rather than inline in
 * the task string - notably PDF transcriptions produced by the document reader.
 *
 * @param attachments - Text attachments, in display order.
 * @returns A wrapped block, or an empty string when there is nothing to render.
 */
export function buildTextAttachmentBlock(attachments: Attachment[]): string {
  const withContent = attachments.filter(attachment => attachment.content);
  if (withContent.length === 0) return '';

  const inner = withContent
    .map(
      attachment =>
        `<nano_file_content type="file" name="${attachment.name}">\n${attachment.content}\n</nano_file_content>`,
    )
    .join('\n');

  return wrapAttachments(inner);
}

/** Split a mixed attachment list into its binary and text halves. */
export function partitionAttachments(attachments: Attachment[]): {
  binary: BinaryAttachment[];
  text: Attachment[];
} {
  const binary: BinaryAttachment[] = [];
  const text: Attachment[] = [];
  for (const attachment of attachments) {
    if (isBinaryAttachment(attachment)) {
      binary.push(attachment);
    } else {
      text.push(attachment);
    }
  }
  return { binary, text };
}
