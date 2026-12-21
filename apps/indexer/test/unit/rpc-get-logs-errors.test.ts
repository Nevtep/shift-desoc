import { HttpRequestError, InternalRpcError, InvalidParamsRpcError, LimitExceededRpcError, RpcRequestError, TimeoutError } from "viem";
import { describe, expect, test } from "vitest";

import { classifyGetLogsError } from "../../src/rpc/get-logs-errors";

// SHI-359: what the catch-up does with an eth_getLogs failure. By HTTP status and JSON-RPC code, never by the URL.
const URL = "https://separate-rate.example/v3/key";
const rpc = (code: number, message: string) => new RpcRequestError({ body: { method: "eth_getLogs" }, error: { code, message }, url: URL });
const http = (status?: number, details = "") => new HttpRequestError({ body: { method: "eth_getLogs" }, status, url: URL, details });

describe("an eth_getLogs failure", () => {
  test.each([
    ["HTTP 429", http(429)],
    ["-32005 with a rate meaning (Infura)", rpc(-32005, "project ID request rate exceeded")],
    ["-32005 with a rate meaning, as viem gives it", new LimitExceededRpcError(rpc(-32005, "daily request count exceeded, request rate limited"))],
    ["-32007 request limit reached", rpc(-32007, "request limit reached")],
    ["a node behind: header not found", rpc(-32000, "header not found")],
    ["-32000 a block beyond the head", rpc(-32000, "block number 0x1f00 is beyond the current head")],
    ["-32000 block not found", rpc(-32000, "block not found")],
    ["-32000 a block after the head, with a range in the words", rpc(-32000, "requested range end 0x2000 is ahead of the head block")],
    ["-32001 resource not found", rpc(-32001, "resource not found")],
    ["-32002 resource unavailable", rpc(-32002, "resource unavailable")],
    ["HTTP 503", http(503)],
    ["no answer at all (fetch failed)", Object.assign(http(undefined, "fetch failed"), { cause: new TypeError("fetch failed") })],
    ["a timeout", new TimeoutError({ body: {}, url: URL })],
  ])("%s waits and asks again: never skipped", (_name, error) => {
    expect(classifyGetLogsError(error)).toBe("transient");
  });

  test.each([
    ["Max range: N (src/rpc/get-logs-range-limit.ts)", Object.assign(new Error("Max range: 450"), { details: "Max range: 450" })],
    ["-32005 too many results (Infura)", rpc(-32005, "query returned more than 10000 results")],
    ["-32005 too many results, as viem gives it", new LimitExceededRpcError(rpc(-32005, "query returned more than 10000 results"))],
    ["-32602 response size (Alchemy)", new InvalidParamsRpcError(rpc(-32602, "Log response size exceeded."))],
    ["-32614 range (QuickNode)", rpc(-32614, "eth_getLogs is limited to a 10,000 range")],
    ["-32000 more than N results (geth)", rpc(-32000, "query returned more than 10000 results")],
    ["HTTP 413", http(413)],
  ])("%s asks for less", (_name, error) => {
    expect(classifyGetLogsError(error)).toBe("limit");
  });

  test.each([
    ["HTTP 502", http(502)],
    ["HTTP 504", http(504)],
    ["HTTP 500", http(500)],
    ["-32603 internal error", new InternalRpcError(rpc(-32603, "internal error"))],
  ])("%s is asked again, then taken for a refusal", (_name, error) => {
    expect(classifyGetLogsError(error)).toBe("server");
  });

  test.each([
    ["a word that contains rate: separate", rpc(-32010, "separate the filters")],
    ["a URL that contains rate", http(400)],
    ["an error the node never explains", new Error("something else")],
  ])("%s is not known", (_name, error) => {
    expect(classifyGetLogsError(error)).toBe("unknown");
  });
});
