// Writes a file so a crash or power cut never leaves it half-written: the data goes to a
// temp file in the same folder, then replaces the target in one rename.

const fs = require("node:fs");
const path = require("node:path");

function writeFileAtomic(filePath, text) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text, "utf8");
    fs.renameSync(tmp, filePath);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}

module.exports = { writeFileAtomic };
