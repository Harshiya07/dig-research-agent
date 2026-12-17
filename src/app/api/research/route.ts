import Anthropic from "@anthropic-ai/sdk";
import { connection } from "next/server";
import { runResearch, type AgentEvent, type Depth } from "@/lib/agent";

export const maxDuration = 300;

const DEPTHS: Depth[] = ["quick", "standard", "deep"];

export async function GET() {
  await connection();
  return Response.json({ serverKey: Boolean(process.env.ANTHROPIC_API_KEY) });
}

export async function POST(req: Request) {
  let body: { topic?: unknown; depth?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const topic = typeof body.topic === "string" ? body.topic.trim() : "";
  const depth = DEPTHS.includes(body.depth as Depth) ? (body.depth as Depth) : "standard";
  if (topic.length < 3 || topic.length > 500) {
    return Response.json({ error: "Topic must be 3–500 characters." }, { status: 400 });
  }

  const userKey = req.headers.get("x-user-api-key")?.trim() || undefined;
  if (!userKey && !process.env.ANTHROPIC_API_KEY) {
    return Response.json(
      { error: "No API key. Add your Anthropic API key in settings." },
      { status: 401 },
    );
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (e: AgentEvent) => {
        try {
          controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
        } catch {
          // client went away
        }
      };
      try {
        await runResearch({ topic, depth, apiKey: userKey, signal: req.signal, emit });
      } catch (err) {
        let message = "Something went wrong.";
        if (err instanceof Anthropic.AuthenticationError) message = "Invalid API key.";
        else if (err instanceof Anthropic.RateLimitError) message = "Rate limited. Try again shortly.";
        else if (err instanceof Anthropic.BadRequestError) message = `Bad request: ${err.message}`;
        else if (err instanceof Anthropic.APIError) message = `API error ${err.status}: ${err.message}`;
        else if (err instanceof Error && err.name === "AbortError") message = "Stopped.";
        else if (err instanceof Error) message = err.message;
        emit({ type: "error", message });
      } finally {
        try {
          controller.close();
        } catch {}
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
