import sharp from "sharp";
import { join } from "node:path";
import { homedir } from "node:os";

const NAVY = "#0f2a52";
const out = join(homedir(), "Downloads");

// Horizontal wordmark: navy rounded badge with "CR" + "CarRentDesk"
const horizontal = (bg) => `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 820 200" width="820" height="200">
  ${bg ? `<rect width="820" height="200" fill="${bg}"/>` : ""}
  <rect x="24" y="36" width="128" height="128" rx="30" fill="${NAVY}"/>
  <text x="88" y="132" font-family="Arial, Helvetica, sans-serif" font-size="70" font-weight="700" fill="#ffffff" text-anchor="middle" letter-spacing="-2">CR</text>
  <text x="182" y="128" font-family="Arial, Helvetica, sans-serif" font-size="74" font-weight="700" fill="${NAVY}" letter-spacing="-1.5">CarRentDesk</text>
</svg>`;

// Square icon: navy badge with CR
const icon = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <rect width="512" height="512" rx="112" fill="${NAVY}"/>
  <text x="256" y="340" font-family="Arial, Helvetica, sans-serif" font-size="250" font-weight="700" fill="#ffffff" text-anchor="middle" letter-spacing="-8">CR</text>
</svg>`;

async function render(svg, file, scale = 1) {
  await sharp(Buffer.from(svg), { density: 300 })
    .resize({ width: Math.round(820 * scale) })
    .png()
    .toFile(join(out, file));
  console.log("wrote", join(out, file));
}

await sharp(Buffer.from(horizontal(null)), { density: 300 }).png().toFile(join(out, "crd-logo.png"));
console.log("wrote", join(out, "crd-logo.png"));

await sharp(Buffer.from(horizontal("#ffffff")), { density: 300 }).png().toFile(join(out, "crd-logo-white-bg.png"));
console.log("wrote", join(out, "crd-logo-white-bg.png"));

await sharp(Buffer.from(icon), { density: 300 }).png().toFile(join(out, "crd-icon.png"));
console.log("wrote", join(out, "crd-icon.png"));

// also drop the SVG source for scalable use
import { writeFileSync } from "node:fs";
writeFileSync(join(out, "crd-logo.svg"), horizontal(null).trim());
console.log("wrote", join(out, "crd-logo.svg"));
