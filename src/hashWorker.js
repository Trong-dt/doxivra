import { sha256 } from "@noble/hashes/sha2.js";

self.onmessage = async (event) => {
  const {
    requestId,
    files,
    chunkSize = 4 * 1024 * 1024,
  } = event.data;

  try {
    const results = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const hasher = sha256.create();

      for (let offset = 0; offset < file.size; offset += chunkSize) {
        const end = Math.min(offset + chunkSize, file.size);
        const buffer = await file.slice(offset, end).arrayBuffer();

        hasher.update(new Uint8Array(buffer));
      }

      const digest = hasher.digest();
      const hash = Array.from(digest)
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");

      results.push({
        name: file.name,
        size: file.size,
        hash,
      });

      self.postMessage({
        type: "progress",
        requestId,
        completed: i + 1,
        total: files.length,
      });
    }

    self.postMessage({
      type: "done",
      requestId,
      results,
    });
  } catch (error) {
    self.postMessage({
      type: "error",
      requestId,
      message: error.message || "Không thể kiểm tra nội dung file.",
    });
  }
};
