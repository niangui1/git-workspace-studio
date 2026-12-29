const assert = require("node:assert/strict");
const vscode = require("vscode");

exports.run = async function () {
  console.log("GWS_HOST_STAGE: activating development extension");
  const extension = vscode.extensions.getExtension("local-workbench.git-workspace-studio");
  assert.ok(extension, "Extension should be discovered by VS Code");
  await extension.activate(); assert.ok(extension.isActive);
  console.log("GWS_HOST_STAGE: opening webview");
  assert.equal(vscode.workspace.isTrusted, true, "Isolated fixture must be trusted");
  const commands = await vscode.commands.getCommands();
  assert.ok(commands.includes("gitWorkspaceStudio.open"));
  await vscode.commands.executeCommand("gitWorkspaceStudio.open");
  const deadline = Date.now() + 15000;
  while (!vscode.window.tabGroups.all.flatMap(group => group.tabs).some(tab => tab.label === "Git Workspace Studio") && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(vscode.window.tabGroups.all.flatMap(group => group.tabs).some(tab => tab.label === "Git Workspace Studio"));
  const repository = process.env.GWS_HOST_REPO;
  const hash = process.env.GWS_HOST_HASH;
  const uri = vscode.Uri.from({ scheme: "gws-content", path: "/smoke.txt", query: new URLSearchParams({ repo: repository, ref: hash, path: "smoke.txt" }).toString() });
  const document = await vscode.workspace.openTextDocument(uri);
  console.log("GWS_HOST_STAGE: verifying Git document and refreshing state");
  assert.equal(document.getText(), "host smoke\n");
  await vscode.commands.executeCommand("gitWorkspaceStudio.refresh");
  console.log("GWS_HOST_SMOKE_OK: activation, commands, webview tab and Git content provider");
};
