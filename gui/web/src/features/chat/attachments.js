import {
  IMAGE_MIME_TYPES,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_COUNT,
} from "../../../../shared/image-attachment-limits.ts";

export function validateImageFiles(files, existingCount = 0) {
  const fileList = Array.from(files ?? []);
  const errors = [];
  if (existingCount + fileList.length > MAX_IMAGE_COUNT) {
    errors.push(`Attach up to ${MAX_IMAGE_COUNT} images.`);
  }
  for (const file of fileList) {
    if (!IMAGE_MIME_TYPES.has(file.type)) {
      errors.push(`${file.name || "Image"} must be PNG, JPEG, or WebP.`);
    }
    if (file.size > MAX_IMAGE_BYTES) {
      errors.push(`${file.name || "Image"} must be 5 MB or smaller.`);
    }
  }
  return errors;
}

export function imageFilesFromClipboardData(clipboardData) {
  if (!clipboardData) return [];
  const itemFiles = Array.from(clipboardData.items ?? [])
    .filter((item) => item?.kind === "file" && IMAGE_MIME_TYPES.has(item.type))
    .map((item) => item.getAsFile?.())
    .filter(Boolean);
  if (itemFiles.length > 0) return itemFiles;
  return Array.from(clipboardData.files ?? []).filter((file) => IMAGE_MIME_TYPES.has(file.type));
}

export async function attachmentsFromImageFiles(files) {
  const attachments = [];
  for (const file of Array.from(files ?? [])) {
    attachments.push({
      kind: "image",
      name: file.name || "Pasted image",
      data: await readFileAsBase64(file),
      mimeType: file.type,
    });
  }
  return attachments;
}

/**
 * Validates, encodes and adds picked or pasted images. Returns false, after
 * showing the first problem, when the files are refused.
 */
export async function addImageFiles(files, { pendingAttachments, onAddAttachment, setToast }) {
  const imageCount = pendingAttachments.filter((attachment) => attachment.kind === "image").length;
  const errors = validateImageFiles(files, imageCount);
  if (errors.length > 0) {
    setToast?.(errors[0], { destructive: true });
    return false;
  }
  for (const attachment of await attachmentsFromImageFiles(files)) {
    onAddAttachment?.(attachment);
  }
  return true;
}

export function attachmentLabel(attachment) {
  if (!attachment) return "Attachment";
  if (attachment.kind === "image") return attachment.name || "Image";
  if (attachment.kind === "portfolio") return attachment.label || "Portfolio";
  if (attachment.kind === "watchlist") return attachment.label || "Watchlist";
  if (attachment.kind === "report") return attachment.label || "Latest report";
  return attachment.label || "Attachment";
}

export function attachmentsForRequest(attachments) {
  const images = [];
  const saved = [];
  for (const attachment of attachments ?? []) {
    if (attachment.kind === "image") {
      images.push({ data: attachment.data, mimeType: attachment.mimeType });
    } else {
      saved.push({ kind: attachment.kind, ...(attachment.id ? { id: attachment.id } : {}) });
    }
  }
  return {
    ...(images.length > 0 ? { images } : {}),
    ...(saved.length > 0 ? { attachments: saved } : {}),
  };
}

export function attachmentsForOptimisticMessage(attachments) {
  return Array.from(attachments ?? [])
    .map((attachment) => ({
      kind: String(attachment?.kind || ""),
      label: attachmentLabel(attachment),
    }))
    .filter((attachment) => attachment.kind);
}

async function readFileAsBase64(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}
