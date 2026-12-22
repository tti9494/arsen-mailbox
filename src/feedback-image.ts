import { decodeImageBase64, inspectImage } from "./image-data";
import { Refused } from "./policy";

export const feedbackAttachmentsEnabled = (env: { FEEDBACK_ATTACHMENTS?: string }) => env.FEEDBACK_ATTACHMENTS === "on";
export const screenshotLimit = 131072;

// Restrict screenshots to non-interlaced 8-bit RGB(A) PNGs. Inflate with a pixel budget.
export async function screenshot(value: unknown) {
  const image = inspectImage("image/png", decodeImageBase64(value, screenshotLimit), screenshotLimit, 1280);
  const bytes = image.data;
  if (bytes[24] !== 8 || ![2, 6].includes(bytes[25]) || bytes[28] !== 0) throw new Refused("image_invalid");
  const row = 1 + image.width * (bytes[25] === 2 ? 3 : 4);
  const expected = image.height * row;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks: ArrayBuffer[] = [];
  for (let offset = 8; offset < bytes.length;) {
    const size = view.getUint32(offset);
    if (view.getUint32(offset + 4) === 0x49444154) chunks.push(bytes.slice(offset + 8, offset + 8 + size).buffer);
    offset += size + 12;
  }
  const reader = new Blob(chunks).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  let decoded = 0;
  try {
    for (;;) {
      const { value: chunk, done } = await reader.read();
      if (done) break;
      if (decoded + chunk.length > expected) throw new Refused("image_invalid");
      for (let index = (row - decoded % row) % row; index < chunk.length; index += row)
        if (chunk[index] > 4) throw new Refused("image_invalid");
      decoded += chunk.length;
    }
    if (decoded !== expected) throw new Refused("image_invalid");
  } catch {
    await reader.cancel().catch(() => {});
    throw new Refused("image_invalid");
  }
  return bytes.toBase64();
}
