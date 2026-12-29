import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// 同梱の gantt-task-react の dist が .gitignore の dist/ に巻き込まれ、公開リポジトリから取っただけでは
// 型検査もビルドも通らなかった（2026-12-29）。
const vendor = new URL("../vendor/gantt-task-react/", import.meta.url);

test("the vendored gantt package carries its built files and its licence", () => {
  const pkg = JSON.parse(readFileSync(new URL("package.json", vendor), "utf8"));
  for (const file of [pkg.main, pkg.module, pkg.types, "dist/index.css"])
    assert.ok(existsSync(new URL(file, vendor)), `${file} is missing`);
  assert.equal(pkg.license, "MIT");
  assert.match(readFileSync(new URL("LICENSE", vendor), "utf8"), /MIT License[\s\S]*Copyright \(c\)/);
});

test("git ignores build output everywhere except the vendored package", (t) => {
  const cwd = fileURLToPath(new URL("..", import.meta.url));
  // --no-index: すでに追跡しているかに関わらず、.gitignore の決まりだけを見る。
  const ignored = (path) => {
    try {
      execFileSync("git", ["check-ignore", "-q", "--no-index", path], { cwd, stdio: "ignore" });
      return true;
    } catch (error) {
      if (error.status === 1) return false;
      throw error;
    }
  };
  try {
    execFileSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd, stdio: "ignore" });
  } catch {
    return t.skip("not a git checkout");
  }
  for (const file of ["index.js", "index.modern.js", "index.d.ts", "index.css", "types/public-types.d.ts"])
    assert.equal(ignored(`vendor/gantt-task-react/dist/${file}`), false, file);
  for (const path of ["dist/index.html", "../dist/bundle.txt", "vendor/other/dist/index.js"])
    assert.equal(ignored(path), true, path);
});
