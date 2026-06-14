import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/events";

export async function POST(req: NextRequest) {
  const body = await req.json();
  const { url, name } = body as { url: string; name?: string };

  if (!url) {
    return NextResponse.json({ error: "URL is required" }, { status: 400 });
  }

  try {
    const peerRes = await fetch(`${url}/federation/peers`, {
      headers: { "Accept": "application/json" },
      signal: AbortSignal.timeout(5000),
    });

    if (!peerRes.ok) {
      return NextResponse.json(
        { success: false, error: `Peer returned ${peerRes.status}` },
        { status: 502 }
      );
    }

    const peerId = crypto.randomUUID();
    const peer = await prisma.federationPeer.create({
      data: {
        peerId,
        name: name || url,
        url,
        capabilities: JSON.stringify([]),
        trustScore: 0.5,
      },
    });

    await logEvent("federation", `Connected to peer: ${peer.name}`, {
      peerId: peer.peerId,
      url,
    });

    return NextResponse.json({ success: true, peer });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    await logEvent("federation", `Failed to connect to peer: ${msg}`, { url, error: msg });
    return NextResponse.json(
      { success: false, error: msg },
      { status: 500 }
    );
  }
}