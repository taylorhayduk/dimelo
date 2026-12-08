// Turns the confusing Postgres errors you get from talking to the wrong server
// into a message that says what's going on and how to check.

const WRONG_SERVER_CODES = new Set([
  "28000", // invalid_authorization_specification: role "dimelo" does not exist
  "28P01", // invalid_password
  "3D000", // invalid_catalog_name: database "dimelo" does not exist
]);

export function explainConnectionError(err: unknown, connectionString = process.env.DATABASE_URL): string | null {
  const e = err as { code?: string; message?: string };
  let url: URL;
  try {
    url = new URL(connectionString ?? "");
  } catch {
    return null;
  }
  const port = url.port || "5432";
  const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname);
  if (!local) return null;

  if (e.code && WRONG_SERVER_CODES.has(e.code)) {
    return [
      `Postgres at ${url.hostname}:${port} rejected us: ${e.message}`,
      "",
      "That server is probably not Dímelo's Docker Postgres. Another Postgres (Homebrew,",
      "Postgres.app, an old container) is likely listening on the same port and answering first.",
      "",
      `  Check what's listening:  lsof -nP -iTCP:${port} -sTCP:LISTEN`,
      "  Fix: stop that server, or pick a free port with DIMELO_PG_PORT in .env,",
      "       update DATABASE_URL to match, then run: npm run db:up",
    ].join("\n");
  }
  if (e.code === "ECONNREFUSED") {
    return [
      `Nothing is listening on ${url.hostname}:${port}.`,
      "  Start the dev database with: npm run db:up",
      "  If you changed DIMELO_PG_PORT in .env, make sure DATABASE_URL uses the same port.",
    ].join("\n");
  }
  return null;
}
