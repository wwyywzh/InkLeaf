import { NextRequest, NextResponse } from "next/server";
import {
  MCP_DEFAULT_PROTOCOL_VERSION,
  MCP_PROTOCOL_VERSIONS,
  handleMcpJsonRpcMessage,
  isHeavyMcpMessage,
  verifyMcpBearerToken,
} from "@/lib/mcp-server";

export const runtime = "nodejs";

const MAX_BODY_BYTES = 512 * 1024;
const MAX_BATCH_SIZE = 20;
const MAX_HEAVY_CALLS_PER_BATCH = 2;

function buildHeaders(
  protocolVersion: string = MCP_DEFAULT_PROTOCOL_VERSION,
  extra?: Record<string, string>
): Record<string, string> {
  return {
    "MCP-Protocol-Version": protocolVersion,
    "Cache-Control": "no-store",
    ...(extra || {}),
  };
}

/**
 * Validates incoming `MCP-Protocol-Version` header when present.
 * Returns the accepted version or a 400 error response if unsupported.
 */
function resolveProtocolVersion(
  req: NextRequest
): { ok: true; version: string } | { ok: false; response: NextResponse } {
  const headerVal = req.headers.get("mcp-protocol-version")?.trim();
  if (!headerVal) {
    return { ok: true, version: MCP_DEFAULT_PROTOCOL_VERSION };
  }
  if ((MCP_PROTOCOL_VERSIONS as readonly string[]).includes(headerVal)) {
    return { ok: true, version: headerVal };
  }
  return {
    ok: false,
    response: NextResponse.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32600,
          message: `Unsupported MCP-Protocol-Version: ${headerVal}`,
        },
      },
      { status: 400, headers: buildHeaders() }
    ),
  };
}

/**
 * Defends against cross-site browser requests per MCP Streamable HTTP guidance.
 * Non-browser MCP clients omit `Origin` and pass through.
 * When `Origin` is present, requires http(s) scheme and exact scheme+host match
 * (honoring X-Forwarded-* only when TRUST_PROXY=1, or explicit MCP_ALLOWED_ORIGINS).
 */
function checkOrigin(req: NextRequest): NextResponse | null {
  const origin = req.headers.get("origin");
  if (!origin) return null;

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return NextResponse.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32000, message: "Invalid Origin" },
      },
      { status: 403, headers: buildHeaders() }
    );
  }

  if (parsedOrigin.protocol !== "http:" && parsedOrigin.protocol !== "https:") {
    return NextResponse.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32000, message: "Forbidden Origin scheme" },
      },
      { status: 403, headers: buildHeaders() }
    );
  }

  const normalizedOrigin = parsedOrigin.origin.toLowerCase();

  const extraAllowed = (process.env.MCP_ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (extraAllowed.includes(normalizedOrigin)) {
    return null;
  }

  const trustProxy = process.env.TRUST_PROXY === "1";
  let expectedHost = (req.headers.get("host") || req.nextUrl.host || "")
    .trim()
    .toLowerCase();
  let expectedProto = req.nextUrl.protocol.replace(/:$/, "").toLowerCase();

  if (trustProxy) {
    const xfh = req.headers.get("x-forwarded-host");
    if (xfh) {
      const parts = xfh
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      if (parts.length > 0) expectedHost = parts[parts.length - 1];
    }
    const xfp = req.headers.get("x-forwarded-proto");
    if (xfp) {
      const parts = xfp
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      if (parts.length > 0 && (parts[parts.length - 1] === "http" || parts[parts.length - 1] === "https")) {
        expectedProto = parts[parts.length - 1];
      }
    }
  }

  const expectedOrigin = expectedHost ? `${expectedProto}://${expectedHost}` : "";
  if (!expectedOrigin || normalizedOrigin !== expectedOrigin) {
    return NextResponse.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32000, message: "Forbidden Origin" },
      },
      { status: 403, headers: buildHeaders() }
    );
  }

  return null;
}

function authErrorResponse(
  auth: { ok: false; status: 401 | 403 | 503; error: string },
  protocolVersion: string
): NextResponse {
  const extra: Record<string, string> = {};
  if (auth.status === 401) {
    extra["WWW-Authenticate"] = 'Bearer realm="inkleaf-mcp"';
  }
  return NextResponse.json(
    {
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32001,
        message: auth.error,
      },
    },
    { status: auth.status, headers: buildHeaders(protocolVersion, extra) }
  );
}

/**
 * Streams request body with a hard byte budget so chunked transfers without
 * Content-Length cannot buffer unbounded payloads into memory.
 */
async function readBoundedText(
  req: NextRequest,
  maxBytes: number
): Promise<{ ok: true; text: string } | { ok: false; status: 400 | 413; error: string }> {
  const contentLengthHeader = req.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, status: 413, error: "Request body too large" };
    }
  }

  if (!req.body) {
    return { ok: true, text: "" };
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return { ok: false, status: 413, error: "Request body too large" };
        }
        chunks.push(value);
      }
    }
    const merged = Buffer.concat(
      chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)),
      total
    );
    return { ok: true, text: merged.toString("utf8") };
  } catch {
    return { ok: false, status: 400, error: "Failed to read request body" };
  }
}

export async function POST(req: NextRequest) {
  const originDenied = checkOrigin(req);
  if (originDenied) return originDenied;

  const proto = resolveProtocolVersion(req);
  if (!proto.ok) return proto.response;

  const auth = verifyMcpBearerToken(req.headers.get("authorization"));
  if (!auth.ok) return authErrorResponse(auth, proto.version);

  const bodyRes = await readBoundedText(req, MAX_BODY_BYTES);
  if (!bodyRes.ok) {
    return NextResponse.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: bodyRes.status === 413 ? -32600 : -32700,
          message: bodyRes.error,
        },
      },
      { status: bodyRes.status, headers: buildHeaders(proto.version) }
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyRes.text);
  } catch {
    return NextResponse.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: invalid JSON" },
      },
      { status: 400, headers: buildHeaders(proto.version) }
    );
  }

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      return NextResponse.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid Request: empty batch" },
        },
        { status: 400, headers: buildHeaders(proto.version) }
      );
    }
    if (parsed.length > MAX_BATCH_SIZE) {
      return NextResponse.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32600,
            message: `Batch size exceeds limit of ${MAX_BATCH_SIZE}`,
          },
        },
        { status: 400, headers: buildHeaders(proto.version) }
      );
    }
    const heavyCount = parsed.filter(isHeavyMcpMessage).length;
    if (heavyCount > MAX_HEAVY_CALLS_PER_BATCH) {
      return NextResponse.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32000,
            message: `Batch contains too many heavy content-parsing calls (max ${MAX_HEAVY_CALLS_PER_BATCH})`,
          },
        },
        { status: 400, headers: buildHeaders(proto.version) }
      );
    }

    let responseVersion = proto.version;
    const responses = [];
    for (const item of parsed) {
      const outcome = await handleMcpJsonRpcMessage(item);
      if (outcome.protocolVersion) responseVersion = outcome.protocolVersion;
      if (outcome.response !== null) responses.push(outcome.response);
    }
    if (responses.length === 0) {
      return new NextResponse(null, {
        status: 202,
        headers: buildHeaders(responseVersion),
      });
    }
    return NextResponse.json(responses, {
      status: 200,
      headers: buildHeaders(responseVersion),
    });
  }

  const outcome = await handleMcpJsonRpcMessage(parsed);
  const responseVersion = outcome.protocolVersion || proto.version;
  if (outcome.response === null) {
    return new NextResponse(null, {
      status: 202,
      headers: buildHeaders(responseVersion),
    });
  }
  return NextResponse.json(outcome.response, {
    status: outcome.httpStatus ?? 200,
    headers: buildHeaders(responseVersion),
  });
}

export async function GET(req: NextRequest) {
  const originDenied = checkOrigin(req);
  if (originDenied) return originDenied;

  const proto = resolveProtocolVersion(req);
  if (!proto.ok) return proto.response;

  const auth = verifyMcpBearerToken(req.headers.get("authorization"));
  if (!auth.ok) return authErrorResponse(auth, proto.version);

  return NextResponse.json(
    { error: "This MCP endpoint uses Streamable HTTP POST requests." },
    {
      status: 405,
      headers: buildHeaders(proto.version, { Allow: "POST, DELETE" }),
    }
  );
}

export async function DELETE(req: NextRequest) {
  const originDenied = checkOrigin(req);
  if (originDenied) return originDenied;

  const proto = resolveProtocolVersion(req);
  if (!proto.ok) return proto.response;

  const auth = verifyMcpBearerToken(req.headers.get("authorization"));
  if (!auth.ok) return authErrorResponse(auth, proto.version);

  return new NextResponse(null, {
    status: 204,
    headers: buildHeaders(proto.version),
  });
}
