const assert = require("node:assert/strict");
const vscode = require("vscode");

exports.run = async () => {
  const value = await vscode.commands.executeCommand("runner.sample.multiply", 6, 7);
  assert.equal(vscode.extensions.getExtension("runner.sample")?.isActive, true);
  assert.equal(value, ["darwin", process.arch, vscode.version, 42].join(" "));
  assert.equal(vscode.window.activeTextEditor.document.getText(), value);
};
