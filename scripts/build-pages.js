const fs = require("fs/promises");
const path = require("path");

const root = path.resolve(__dirname, "..");
const publicDir = path.join(root, "public");
const dataDir = path.join(root, "data");
const distDir = path.join(root, "dist");

async function copyDir(source, target) {
  await fs.mkdir(target, { recursive: true });
  const entries = await fs.readdir(source, { withFileTypes: true });
  for (const entry of entries) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) {
      await copyDir(from, to);
    } else {
      await fs.copyFile(from, to);
    }
  }
}

async function rewriteHtmlLinks() {
  const files = await fs.readdir(distDir);
  const htmlFiles = files.filter((file) => file.endsWith(".html"));
  for (const file of htmlFiles) {
    const target = path.join(distDir, file);
    let html = await fs.readFile(target, "utf8");
    html = html
      .replaceAll('href="/', 'href="./')
      .replaceAll('src="/', 'src="./')
      .replaceAll('href="/admin.html"', 'href="./admin.html"')
      .replaceAll('href="/account.html"', 'href="./account.html"');
    await fs.writeFile(target, html, "utf8");
  }
}

async function build() {
  await fs.rm(distDir, { recursive: true, force: true });
  await copyDir(publicDir, distDir);
  await copyDir(dataDir, path.join(distDir, "data"));
  await rewriteHtmlLinks();
  await fs.writeFile(path.join(distDir, ".nojekyll"), "", "utf8");
}

build().catch((error) => {
  console.error(error);
  process.exit(1);
});
