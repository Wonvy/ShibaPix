/** For Claude Desktop and others that keep their MCP servers in a JSON file. */
export function mcpConfig(command: string): string {
  return JSON.stringify({ mcpServers: { shibapix: { command, args: ["mcp"] } } }, null, 2);
}

/** Quoted so that PowerShell, cmd, bash and zsh all take the path as it is. */
export function claudeCodeCommand(command: string, windows: boolean): string {
  const path = windows ? `"${command}"` : `'${command.replaceAll("'", "'\\''")}'`;
  return `claude mcp add --scope user shibapix -- ${path} mcp`;
}
