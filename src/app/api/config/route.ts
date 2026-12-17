import { connection } from "next/server";

/** Tells the browser which free API keys the server already has. */
export async function GET() {
  await connection();
  return Response.json({
    gemini: Boolean(process.env.GEMINI_API_KEY),
    tavily: Boolean(process.env.TAVILY_API_KEY),
  });
}
