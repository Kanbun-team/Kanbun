import { describe, expect, it } from "vitest";
import { classifyMessage, decodeHeaderValue, headerMismatch, mcpEnabled, negotiateLegacy, rpcError } from "@/lib/mcp";

// The MCP endpoint's protocol helpers (docs/MCP.md).

const headers = (h: Record<string, string>) => new Headers(h);
const call = (name: string, version = "2026-07-28") => ({
  jsonrpc: "2.0" as const,
  id: 1,
  method: "tools/call",
  params: { name, arguments: {}, _meta: { "io.modelcontextprotocol/protocolVersion": version } },
});

describe("mcpEnabled", () => {
  it("is off unless MCP_ENABLED says on", () => {
    expect(mcpEnabled({})).toBe(false);
    expect(mcpEnabled({ MCP_ENABLED: "" })).toBe(false);
    expect(mcpEnabled({ MCP_ENABLED: "0" })).toBe(false);
    expect(mcpEnabled({ MCP_ENABLED: "false" })).toBe(false);
    for (const v of ["1", "true", "TRUE", "yes", "on", " 1 "]) expect(mcpEnabled({ MCP_ENABLED: v })).toBe(true);
  });
});

describe("negotiateLegacy", () => {
  it("answers with the version asked for when it is supported, else the newest legacy one", () => {
    expect(negotiateLegacy("2025-06-18")).toBe("2025-06-18");
    expect(negotiateLegacy("2025-03-26")).toBe("2025-03-26");
    expect(negotiateLegacy("2024-11-05")).toBe("2025-11-25");
    expect(negotiateLegacy("2026-07-28")).toBe("2025-11-25");
    expect(negotiateLegacy(undefined)).toBe("2025-11-25");
  });
});

describe("classifyMessage", () => {
  it("tells requests, notifications and responses apart", () => {
    expect(classifyMessage({ jsonrpc: "2.0", id: 7, method: "ping" }).kind).toBe("request");
    expect(classifyMessage({ jsonrpc: "2.0", id: "a", method: "tools/list", params: {} }).kind).toBe("request");
    expect(classifyMessage({ jsonrpc: "2.0", method: "notifications/initialized" }).kind).toBe("notification");
    expect(classifyMessage({ jsonrpc: "2.0", id: 1, result: {} }).kind).toBe("response");
  });

  it("refuses batches and malformed messages", () => {
    expect(classifyMessage([{ jsonrpc: "2.0", id: 1, method: "ping" }]).kind).toBe("invalid");
    expect(classifyMessage({ id: 1, method: "ping" }).kind).toBe("invalid");
    expect(classifyMessage({ jsonrpc: "2.0", id: 1 }).kind).toBe("invalid");
    expect(classifyMessage({ jsonrpc: "2.0", id: 1, method: "ping", params: [] }).kind).toBe("invalid");
    expect(classifyMessage({ jsonrpc: "2.0", id: { x: 1 }, method: "ping" }).kind).toBe("invalid");
    expect(classifyMessage("ping").kind).toBe("invalid");
  });
});

describe("decodeHeaderValue", () => {
  it("passes plain ASCII and decodes the base64 form", () => {
    expect(decodeHeaderValue("create_card")).toBe("create_card");
    expect(decodeHeaderValue(`=?base64?${Buffer.from("Hello, 世界").toString("base64")}?=`)).toBe("Hello, 世界");
    expect(decodeHeaderValue("caf\u00e9")).toBeNull();
  });
});

describe("headerMismatch", () => {
  it("accepts headers that mirror the body", () => {
    expect(headerMismatch(headers({ "mcp-method": "tools/call", "mcp-name": "get_card" }), "2026-07-28", call("get_card"))).toBeNull();
    expect(headerMismatch(headers({ "mcp-method": "tools/list" }), "2026-07-28", { jsonrpc: "2.0", method: "tools/list" })).toBeNull();
  });

  it("finds missing and mismatched headers", () => {
    expect(headerMismatch(headers({}), "2026-07-28", call("get_card"))).toMatch(/Mcp-Method/);
    expect(headerMismatch(headers({ "mcp-method": "tools/list" }), "2026-07-28", call("get_card"))).toMatch(/does not match/);
    expect(headerMismatch(headers({ "mcp-method": "tools/call" }), "2026-07-28", call("get_card"))).toMatch(/Mcp-Name/);
    expect(headerMismatch(headers({ "mcp-method": "tools/call", "mcp-name": "create_card" }), "2026-07-28", call("get_card"))).toMatch(
      /does not match/
    );
    expect(
      headerMismatch(headers({ "mcp-method": "tools/call", "mcp-name": "get_card" }), "2026-07-28", call("get_card", "2025-11-25"))
    ).toMatch(/_meta/);
  });
});

describe("rpcError", () => {
  it("leaves out the id when there is none", () => {
    expect(rpcError(null, -32600, "x")).toEqual({ jsonrpc: "2.0", error: { code: -32600, message: "x" } });
    expect(rpcError(3, -32022, "x", { supported: [] })).toEqual({
      jsonrpc: "2.0",
      id: 3,
      error: { code: -32022, message: "x", data: { supported: [] } },
    });
  });
});
