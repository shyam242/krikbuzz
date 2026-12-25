import { readFileSync } from "node:fs";
import path from "node:path";

export default function HomePage() {
  const source = readFileSync(path.join(process.cwd(), "public", "index.html"), "utf8")
    .replace(/\r\n?/g, "\n");
  const body = source.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1];
  const markup = body?.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "") || "";

  return <div className="min-h-screen" suppressHydrationWarning dangerouslySetInnerHTML={{ __html: markup }} />;
}
