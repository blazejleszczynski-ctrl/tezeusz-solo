import fs from "fs/promises";
import path from "path";
import AdmZip from "adm-zip";
import { appendArtifact } from "../helpers/artifacts.js";

const DOWNLOADS_DIR = "./workspace/downloads";

export async function downloadBinaryHandler({ url, filename }, currentTurn) {
  const res = await fetch(url);
  if (!res.ok) {
    throw Object.assign(
      new Error(`Failed to download: HTTP ${res.status}`),
      { retryable: false }
    );
  }

  const contentType = res.headers.get("content-type") ?? "application/octet-stream";
  const buffer = Buffer.from(await res.arrayBuffer());

  await fs.mkdir(DOWNLOADS_DIR, { recursive: true });

  const defaultName = url.split("/").pop()?.split("?")[0] ?? `file-${Date.now()}`;
  const savedName = filename ?? defaultName;
  const filePath = path.join(DOWNLOADS_DIR, savedName);

  await fs.writeFile(filePath, buffer);

  const artifactId = await appendArtifact({
    type: "tool_response",
    title: `download_binary — ${savedName} (${buffer.length} bytes)`,
    content: null,
    payload: { url, filePath, contentType, sizeBytes: buffer.length },
    errorMessage: null,
    relevance: "MID",
    created_turn: currentTurn,
    update_turn: currentTurn,
  });

  return { artifactId, filePath, contentType, sizeBytes: buffer.length };
}

export async function extractZipHandler({ filePath, targetDir }, currentTurn) {
  const resolvedTarget = targetDir ?? "./workspace/notes";

  const buffer = await fs.readFile(filePath);
  const zip = new AdmZip(buffer);
  const entries = zip.getEntries();

  await fs.mkdir(resolvedTarget, { recursive: true });

  const files = {};
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const name = path.basename(entry.entryName);
    const content = entry.getData().toString("utf8");
    await fs.writeFile(path.join(resolvedTarget, name), content, "utf-8");
    files[name] = content;
  }

  const artifactId = await appendArtifact({
    type: "tool_response",
    title: `extract_zip — ${Object.keys(files).length} files from ${path.basename(filePath)}`,
    content: null,
    payload: { filePath, targetDir: resolvedTarget, fileCount: Object.keys(files).length, files },
    errorMessage: null,
    relevance: "HIGH",
    created_turn: currentTurn,
    update_turn: currentTurn,
  });

  return { artifactId, fileCount: Object.keys(files).length, fileNames: Object.keys(files) };
}
