import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, "dist");
fs.mkdirSync(distDir, { recursive: true });

// Bundle JS into a single IIFE string
const jsResult = await esbuild.build({
  entryPoints: [path.join(__dirname, "ui", "app.js")],
  bundle: true,
  format: "iife",
  write: false,
  target: ["es2022"],
  minify: true,
});
const jsCode = jsResult.outputFiles[0].text;

// Bundle CSS (our styles + katex CSS with embedded woff2 fonts)
const cssEntry = path.join(__dirname, "ui", "bundle.css");
fs.writeFileSync(
  cssEntry,
  `@import "katex/dist/katex.min.css";\n@import "./styles.css";\n`,
  "utf8"
);

const cssResult = await esbuild.build({
  entryPoints: [cssEntry],
  bundle: true,
  write: false,
  minify: true,
  loader: {
    ".woff2": "dataurl",
    ".woff": "empty",
    ".ttf": "empty",
  },
});
const cssCode = cssResult.outputFiles[0].text;
fs.unlinkSync(cssEntry);

// Safely embed into a single self-contained HTML document
const safeJs = jsCode.replace(/<\/script>/gi, "<\\/script>");
const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>MD Reviser</title>
  <style>${cssCode}</style>
</head>
<body>
  <div id="root"></div>
  <script>${safeJs}</script>
</body>
</html>
`;

const outFile = path.join(distDir, "app.html");
fs.writeFileSync(outFile, html, "utf8");
const kb = (Buffer.byteLength(html, "utf8") / 1024).toFixed(1);
console.log(`Built ${outFile} (${kb} KiB)`);
