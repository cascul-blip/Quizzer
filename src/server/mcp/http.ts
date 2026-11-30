import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { QuizStore } from "../quiz/store.ts";
import { createMcpServer } from "./tools.ts";

const METHOD_NOT_ALLOWED_BODY = JSON.stringify({
  jsonrpc: "2.0",
  error: { code: -32000, message: "Method not allowed." },
  id: null,
});

export async function handleMcpRequest(req: Request, store: QuizStore, version: string): Promise<Response> {
  // why: stateless JSON-only MCP has no standalone SSE stream or sessions; 405 tells Streamable HTTP clients not to open GET SSE.
  if (req.method !== "POST") {
    return new Response(METHOD_NOT_ALLOWED_BODY, {
      status: 405,
      headers: {
        Allow: "POST",
        "Content-Type": "application/json",
      },
    });
  }
  const server = createMcpServer(store, version);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  try {
    await server.connect(transport);
    return await transport.handleRequest(req);
  } finally {
    await transport.close();
    await server.close();
  }
}
