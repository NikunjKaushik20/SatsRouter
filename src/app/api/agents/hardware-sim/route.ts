import { runHardwareSim } from "@/agents/hardwareSim";

export async function POST(req: Request) {
  // We can pass a flag to force the "warming_up" scam state to test the Judge
  const body = await req.json().catch(() => ({}));
  const mode = body.simulateWarmup ? "warming_up" : "normal";

  const result = await runHardwareSim(mode);
  return Response.json(result);
}
