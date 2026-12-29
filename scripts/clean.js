const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
for (const name of ["dist", "release"]) {
    const target = path.join(root, name);
    if (fs.existsSync(target))
        fs.rmSync(target, { recursive: true, force: true });
}
