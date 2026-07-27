const fs = require("fs");
const path = require("path");

const UPLOADS_DIR = path.join(__dirname, "..", "uploads");

// Creates server/uploads/ on disk if it does not exist yet
const ensureUploadsDir = () => {
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
};

// Extracts the stored filename from a full upload URL or path string
const getFilenameFromFileUrl = (fileUrl) => {
  if (!fileUrl) {
    return null;
  }

  try {
    const pathname = new URL(fileUrl).pathname;
    return path.basename(pathname);
  } catch {
    return path.basename(fileUrl);
  }
};

// Deletes the uploaded file from disk using its stored URL
const deleteUploadedFile = (fileUrl) => {
  const filename = getFilenameFromFileUrl(fileUrl);

  if (!filename) {
    return;
  }

  const filePath = path.join(UPLOADS_DIR, filename);

  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
};

module.exports = {
  UPLOADS_DIR,
  ensureUploadsDir,
  deleteUploadedFile,
  getFilenameFromFileUrl,
};
