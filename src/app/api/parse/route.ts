import { MAX_DOCUMENT_CHARS } from "@/lib/config";
import { parseDocumentBuffer } from "@/lib/documentParser";

export const runtime = "nodejs";

const MAX_FILE_BYTES = 15 * 1024 * 1024;
const MAX_MULTIPART_BYTES = MAX_FILE_BYTES + 64 * 1024;
const FILE_TOO_LARGE = "The file is too large. Choose a file up to 15 MB.";

function json(body: object, status: number) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data\s*;/i.test(contentType)) {
    return json({ message: "Upload a file using multipart/form-data." }, 400);
  }
  if (Number(request.headers.get("content-length")) > MAX_MULTIPART_BYTES) {
    return json({ message: FILE_TOO_LARGE }, 400);
  }
  let received = 0;
  let tooLarge = false;
  const body = request.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received <= MAX_MULTIPART_BYTES) controller.enqueue(chunk);
      else {
        tooLarge = true;
        controller.error(new Error(FILE_TOO_LARGE));
      }
    },
  }));
  let file: FormDataEntryValue | null;
  try {
    file = (await new Response(body, { headers: { "Content-Type": contentType } }).formData()).get("file");
  } catch {
    return json({ message: tooLarge ? FILE_TOO_LARGE : "We couldn't read the upload. Select the file and try again." }, 400);
  }
  if (!(file instanceof File)) return json({ message: "Choose a file to upload." }, 400);
  if (file.size > MAX_FILE_BYTES) return json({ message: FILE_TOO_LARGE }, 400);
  if (!/\.(pdf|docx|pptx|xlsx|txt)$/i.test(file.name)) {
    return json({ message: "Choose a PDF, DOCX, PPTX, XLSX, or TXT file." }, 400);
  }
  if (!file.size) return json({ message: "The file is empty." }, 400);
  try {
    const document = await parseDocumentBuffer(new Uint8Array(await file.arrayBuffer()), file.name);
    if (!document.text.trim()) {
      return json({ message: "No readable text was found. For a scanned PDF, upload a text-searchable copy or paste the text." }, 400);
    }
    if (document.text.length > MAX_DOCUMENT_CHARS) {
      return json({ message: `The extracted text exceeds the ${MAX_DOCUMENT_CHARS.toLocaleString()}-character limit. Shorten the document and try again.` }, 400);
    }
    return json(document, 200);
  } catch {
    return json({ message: "We couldn't read this file. Check that it opens, isn't encrypted, and uses a supported format." }, 400);
  }
}
