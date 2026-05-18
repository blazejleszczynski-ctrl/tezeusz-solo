export const downloadBinaryDefinition = {
  type: "function",
  function: {
    name: "download_binary",
    description:
      "Downloads a binary file from a URL and saves it to workspace/downloads/. " +
      "Use for ZIP archives, PDFs, images, or any non-text file. " +
      "Returns the local filePath for use with other tools (e.g. extract_zip). " +
      "Do NOT use http_call for binary files — it cannot handle them.",
    parameters: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "URL of the binary file to download",
        },
        filename: {
          type: "string",
          description: "Optional filename override. Defaults to the last URL path segment.",
        },
      },
      required: ["url"],
    },
  },
};

export const extractZipDefinition = {
  type: "function",
  function: {
    name: "extract_zip",
    description:
      "Extracts all text files from a local ZIP archive and returns their full contents as an artifact. " +
      "Use after download_binary to read the contents of a downloaded ZIP file.",
    parameters: {
      type: "object",
      properties: {
        filePath: {
          type: "string",
          description: "Local path to the ZIP file (filePath returned by download_binary).",
        },
        targetDir: {
          type: "string",
          description: "Directory to extract files into. Defaults to workspace/notes/.",
        },
      },
      required: ["filePath"],
    },
  },
};
