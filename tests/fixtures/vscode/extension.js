const vscode = require("vscode");

exports.activate = context => {
  context.subscriptions.push(vscode.commands.registerCommand("runner.sample.multiply", async (a, b) => {
    const uri = vscode.Uri.joinPath(context.extensionUri, "result.txt");
    const document = await vscode.workspace.openTextDocument(uri);
    const editor = await vscode.window.showTextDocument(document);
    const text = [process.platform, process.arch, vscode.version, a * b].join(" ");
    const changed = await editor.edit(edit => edit.replace(document.lineAt(0).range, text));
    if (!changed || !await document.save()) throw new Error("Could not save the calculation");
    return document.getText();
  }));
};
