import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import {
  cancelMcpWritePlan,
  getMcpSettings,
  listMcpAuditLogs,
  listMcpWritePlans,
  saveMcpSettings,
} from "@/lib/db";
import {
  MCP_RESOURCE_TEMPLATES,
  MCP_STATIC_RESOURCES,
  MCP_TOOL_DEFINITIONS,
  toPublicMcpSettings,
} from "@/lib/mcp-server";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const reveal = req.nextUrl.searchParams.get("reveal") === "1";
  const settings = getMcpSettings();

  return NextResponse.json(
    {
      mcp: toPublicMcpSettings(),
      ...(reveal ? { token: settings.token } : {}),
      toolCount: MCP_TOOL_DEFINITIONS.length,
      resourceCount: MCP_STATIC_RESOURCES.length,
      templateCount: MCP_RESOURCE_TEMPLATES.length,
      pendingPlans: listMcpWritePlans({ status: "active", limit: 20 }),
      auditLogs: listMcpAuditLogs(40),
    },
    {
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  let body: Record<string, unknown>;
  try {
    const raw = await req.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return NextResponse.json({ error: "无效的请求体" }, { status: 400 });
    }
    body = raw as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "无效的请求体" }, { status: 400 });
  }

  const action = typeof body.action === "string" ? body.action : "";

  if (action === "rotate_token") {
    const updated = saveMcpSettings({ rotateToken: true });
    return NextResponse.json(
      {
        mcp: toPublicMcpSettings(),
        token: updated.token,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  if (action === "cancel_plan") {
    const planId = typeof body.planId === "string" ? body.planId.trim() : "";
    if (!planId) {
      return NextResponse.json({ error: "缺少 planId" }, { status: 400 });
    }
    const res = cancelMcpWritePlan(planId);
    if (!res.ok) {
      return NextResponse.json({ error: res.reason }, { status: 400 });
    }
    return NextResponse.json({
      ok: true,
      plan: res.plan,
      pendingPlans: listMcpWritePlans({ status: "active", limit: 20 }),
      auditLogs: listMcpAuditLogs(40),
    });
  }

  return NextResponse.json({ error: "不支持的操作" }, { status: 400 });
}
