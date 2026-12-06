import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const installer = process.env["ProgramFiles(x86)"];
const vswhere = installer && join(installer, "Microsoft Visual Studio", "Installer", "vswhere.exe");
if (!vswhere || !existsSync(vswhere)) {
  throw new Error("Install Visual Studio C++ Build Tools to stage the x64 Visual C++ Redistributable DLLs.");
}

const copies = execFileSync(vswhere, [
  "-products", "*", "-find", "VC\\Redist\\MSVC\\**\\x64\\Microsoft.VC*.CRT\\vcruntime140.dll",
], { encoding: "utf8", windowsHide: true });
const order = new Intl.Collator(undefined, { numeric: true });
const redist = copies.split(/\r?\n/).map((line) => line.trim()).flatMap((path) => {
  const match = /\\VC\\Redist\\MSVC\\([\d.]+)\\x64\\Microsoft\.VC\d+\.CRT\\vcruntime140\.dll$/i.exec(path);
  return match && existsSync(join(dirname(path), "vcruntime140_1.dll"))
    ? [{ version: match[1], directory: dirname(path) }] : [];
}).sort((a, b) => order.compare(b.version, a.version))[0];

if (!redist) {
  throw new Error("The x64 Visual C++ Redistributable files are missing from Visual Studio C++ Build Tools.");
}

const target = join(root, "src-tauri", "binaries");
mkdirSync(target, { recursive: true });
for (const file of ["vcruntime140.dll", "vcruntime140_1.dll"]) {
  copyFileSync(join(redist.directory, file), join(target, file));
}
console.log(`Staged Visual C++ ${redist.version} x64 runtime DLLs for app-local installation.`);
