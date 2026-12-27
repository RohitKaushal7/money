import { describe, expect, test } from "bun:test";
import { MCP_CLIENTS, mcpSetup, mcpUrl } from "./mcp-connect";

const origin = "https://money.example.com";

describe("MCP connection instructions", () => {
	test("the server address is the app's own origin plus /mcp", () => {
		expect(mcpUrl(origin)).toBe("https://money.example.com/mcp");
	});

	test("Claude Code gets a command carrying the address and token", () => {
		expect(mcpSetup("claude-code", origin, "money_pat_x").code).toBe(
			'claude mcp add --transport http money https://money.example.com/mcp --header "Authorization: Bearer money_pat_x"',
		);
	});

	test("Codex gets a config.toml block", () => {
		expect(mcpSetup("codex", origin, "money_pat_x").code).toBe(
			[
				"[mcp_servers.money]",
				'url = "https://money.example.com/mcp"',
				'http_headers = { Authorization = "Bearer money_pat_x" }',
			].join("\n"),
		);
	});

	test("other clients get valid JSON with the header", () => {
		expect(JSON.parse(mcpSetup("other", origin, "money_pat_x").code)).toEqual({
			mcpServers: {
				money: {
					type: "http",
					url: "https://money.example.com/mcp",
					headers: { Authorization: "Bearer money_pat_x" },
				},
			},
		});
	});

	test("without a token every client shows a placeholder to replace", () => {
		for (const { key } of MCP_CLIENTS) {
			expect(mcpSetup(key, origin, null).code).toContain("YOUR_TOKEN");
		}
	});
});
