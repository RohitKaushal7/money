/** How to point an MCP client at this app: the address, and what to run or paste for each kind of client. */

export const MCP_CLIENTS = [
	{ key: "claude-code", label: "Claude Code" },
	{ key: "codex", label: "Codex" },
	{ key: "other", label: "Other" },
] as const;
export type McpClient = (typeof MCP_CLIENTS)[number]["key"];

export const mcpUrl = (origin: string) => `${origin}/mcp`;

/** `token` null shows a placeholder: a token is only ever known at the moment it is made. */
export function mcpSetup(
	client: McpClient,
	origin: string,
	token: string | null,
): { where: string; code: string } {
	const url = mcpUrl(origin);
	const bearer = `Bearer ${token ?? "YOUR_TOKEN"}`;
	switch (client) {
		case "claude-code":
			return {
				where: "Run this in a terminal:",
				code: `claude mcp add --transport http money ${url} --header "Authorization: ${bearer}"`,
			};
		case "codex":
			return {
				where: "Add this to ~/.codex/config.toml:",
				code: [
					"[mcp_servers.money]",
					`url = "${url}"`,
					`http_headers = { Authorization = "${bearer}" }`,
				].join("\n"),
			};
		case "other":
			return {
				where:
					"Most clients take this JSON in their MCP settings. The key names can differ a little:",
				code: JSON.stringify(
					{
						mcpServers: {
							money: { type: "http", url, headers: { Authorization: bearer } },
						},
					},
					null,
					2,
				),
			};
	}
}
