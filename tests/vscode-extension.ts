#!/usr/bin/env bun
// The relocated native editor and the experimental ARM64 test run the
// same extension. Run this file directly for just the disposable guest.
import { strict as assert } from "node:assert";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { armGuest, runArmGuest } from "../tools/arm64/guest";
import { diagnostic } from "../tools/core/privacy";
import { temporary } from "../tools/core/process";
import { root } from "../tools/core/runtime";
import { extensionDocument, extensionProject } from "../tools/profiles/chromium/interaction";
import { releases } from "../tools/profiles/chromium/releases";
import { desktopProfile } from "../tools/profiles/registry";

export function prepareExtension(work: string) {
  const directory = join(work, extensionProject);
  mkdirSync(directory, { recursive: true });
  for (const file of ["package.json", "extension.js", "suite.js"]) {
    copyFileSync(join(root, "tests/fixtures/vscode", file), join(directory, file));
  }
  const saved = join(work, extensionDocument);
  writeFileSync(saved, "pending");
  return saved;
}

function verifyArmExtension(work: string) {
  prepareExtension(work);
  const file = join(desktopProfile("vscode")!.path("arm64"), releases.vscode.main);
  const program = { profile: "vscode", file, sha256: releases.vscode.arm64.executable } as const;
  const result = runArmGuest(armGuest(), program, work, [["extension"]], [extensionDocument], [1_200_000]);
  assert.equal(result.cases[0].status, 0);
  const expected = ["darwin", "arm64", releases.vscode.version, 42].join(" ");
  assert.equal(result.files[0].toString(), expected);
  console.log("ARM64 VS Code extension saved " + expected);
}

if (import.meta.main) {
  try {
    if (process.argv.length > 2) throw new Error("Expected bun tests/vscode-extension.ts");
    temporary(verifyArmExtension);
  } catch (error) {
    console.error(diagnostic(error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  }
}
