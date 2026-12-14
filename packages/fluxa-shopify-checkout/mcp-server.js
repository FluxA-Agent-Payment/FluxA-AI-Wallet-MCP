#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ShopifyCheckoutClient } from "./index.js";
import { registerBuyTool } from "./mcp.js";

try {
  const client = ShopifyCheckoutClient.fromEnv();
  const server = new McpServer({ name: "shopify-checkout", version: "0.1.0" });
  registerBuyTool(server, client);
  await server.connect(new StdioServerTransport());
} catch {
  console.error("Check CHECKOUT_SERVICE_URL and use either an App Base URL or a separate bearer token.");
  process.exitCode = 1;
}
