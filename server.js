const http = require("node:http");
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const PORT = parseInt(process.env.PORT || "9876", 10);
const TMP_PNG = "/tmp/clipboard_mcp.png";

const PROTOCOL_VERSION = "2024-11-05";
const SERVER_INFO = { name: "cc-screenshot-mcp", version: "1.0.0" };

// ---------------------------------------------------------------------------
// Clipboard helpers
// ---------------------------------------------------------------------------

function getClipboardImage() {
  return new Promise((resolve, reject) => {
    const script = [
      '-e', 'set png to (the clipboard as «class PNGf»)',
      '-e', `set f to open for access POSIX file "${TMP_PNG}" with write permission`,
      '-e', 'set eof of f to 0',
      '-e', 'write png to f',
      '-e', 'close access f',
    ];
    execFile("osascript", script, (err) => {
      if (err) return reject(err);
      fs.readFile(TMP_PNG, (readErr, buf) => {
        if (readErr) return reject(readErr);
        resolve(buf.toString("base64"));
      });
    });
  });
}

function getClipboardText() {
  return new Promise((resolve, reject) => {
    execFile("pbpaste", (err, stdout) => {
      if (err) return reject(err);
      resolve(stdout);
    });
  });
}

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

const TOOLS = [
  {
    name: "get_clipboard_image",
    description:
      "Read the Mac clipboard as a PNG image. Returns the image base64-encoded. Fails with a text message if the clipboard does not contain an image.",
    inputSchema: { type: "object", properties: {}, required: [] },
  },
  {
    name: "get_clipboard_text",
    description:
      "Read the Mac clipboard as plain text using pbpaste. Useful as a fallback when the clipboard does not contain an image.",
    inputSchema: { type: "object", properties: {}, required: [] },
  },
];

// ---------------------------------------------------------------------------
// MCP method handlers
// ---------------------------------------------------------------------------

async function handleInitialize(_params) {
  return {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: { tools: { listChanged: false } },
    serverInfo: SERVER_INFO,
  };
}

async function handleToolsList(_params) {
  return { tools: TOOLS };
}

async function handleToolsCall(params) {
  const { name } = params || {};

  if (name === "get_clipboard_image") {
    try {
      const base64 = await getClipboardImage();
      return {
        content: [{ type: "image", data: base64, mimeType: "image/png" }],
      };
    } catch {
      return {
        content: [
          {
            type: "text",
            text: "Clipboard does not contain an image (or osascript failed).",
          },
        ],
        isError: true,
      };
    }
  }

  if (name === "get_clipboard_text") {
    try {
      const text = await getClipboardText();
      return { content: [{ type: "text", text }] };
    } catch (err) {
      return {
        content: [{ type: "text", text: `pbpaste failed: ${err.message}` }],
        isError: true,
      };
    }
  }

  return {
    content: [{ type: "text", text: `Unknown tool: ${name}` }],
    isError: true,
  };
}

async function handlePing() {
  return {};
}

const METHOD_HANDLERS = {
  initialize: handleInitialize,
  "notifications/initialized": null, // notification, no response
  ping: handlePing,
  "tools/list": handleToolsList,
  "tools/call": handleToolsCall,
};

// ---------------------------------------------------------------------------
// JSON-RPC 2.0 dispatch
// ---------------------------------------------------------------------------

function jsonRpcError(id, code, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

async function dispatch(body) {
  let req;
  try {
    req = JSON.parse(body);
  } catch {
    return jsonRpcError(null, -32700, "Parse error");
  }

  if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
    return jsonRpcError(req.id, -32600, "Invalid Request");
  }

  // Notifications (no id) don't get a response
  const isNotification = req.id === undefined || req.id === null;

  const handler = METHOD_HANDLERS[req.method];

  if (handler === undefined) {
    if (isNotification) return null;
    return jsonRpcError(req.id, -32601, `Method not found: ${req.method}`);
  }

  // Explicit null means "accepted notification, no handler needed"
  if (handler === null) return null;

  try {
    const result = await handler(req.params);
    if (isNotification) return null;
    return { jsonrpc: "2.0", id: req.id, result };
  } catch (err) {
    if (isNotification) return null;
    return jsonRpcError(req.id, -32603, `Internal error: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------

const server = http.createServer((req, res) => {
  // CORS
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method !== "POST" || req.url !== "/mcp") {
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found. POST /mcp only." }));
    return;
  }

  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", async () => {
    const response = await dispatch(body);
    if (response === null) {
      // Notification — acknowledge with 204 No Content
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(response));
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`cc-screenshot-mcp listening on http://0.0.0.0:${PORT}/mcp`);
});
