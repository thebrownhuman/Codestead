import { describe, expect, it } from "vitest";

import { readUpload } from "../read-upload";

const BOUNDARY = "read-upload-test";

function request(content: Buffer, headers: Record<string, string> = {}) {
  const body = Buffer.concat([
    Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="notes.txt"\r\nContent-Type: text/plain\r\n\r\n`),
    content,
    Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
  ]);
  let offset = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= body.length) return controller.close();
      controller.enqueue(new Uint8Array(body.subarray(offset, offset += 40_000)));
    },
  });
  return {
    body: body.length,
    request: new Request("https://codestead.test/api/files", {
      method: "POST",
      body: stream,
      headers: { "Content-Type": `multipart/form-data; boundary=${BOUNDARY}`, ...headers },
      duplex: "half",
    } as RequestInit),
  };
}

describe("readUpload", () => {
  const content = Buffer.from(Array.from({ length: 1_000_003 }, (_, index) => (index * 31) % 251));

  it("reads the file into one piece of memory sized from Content-Length", async () => {
    const { body } = request(content);
    const upload = await readUpload(request(content, { "Content-Length": String(body) }).request);
    expect(upload?.name).toBe("notes.txt");
    expect(upload?.bytes.equals(content)).toBe(true);
    expect(upload?.bytes.buffer.byteLength).toBe(body);
  });

  it.each([
    ["is missing", {}],
    ["is too small", { "Content-Length": "10" }],
    ["is not a number", { "Content-Length": "many" }],
  ])("returns the same file when Content-Length %s", async (_label, headers) => {
    const upload = await readUpload(request(content, headers as Record<string, string>).request);
    expect(upload?.bytes.equals(content)).toBe(true);
  });
});
