import { connection } from "next/server";

/** Tells the browser whether the server has its own API key configured. */
export async function GET() {
  await connection();
  return Response.json({ serverKey: Boolean(process.env.ANTHROPIC_API_KEY) });
}
