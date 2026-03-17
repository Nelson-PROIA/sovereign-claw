import fs from "fs";
import path from "path";

/**
 * Renders a Mermaid diagram to PNG using the Mermaid Ink API.
 * No dependencies needed — just URL-encode and fetch.
 */
export async function renderDiagram(mermaidCode: string, outputPath: string): Promise<string> {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  // Try Mermaid Ink API (no dependency needed)
  try {
    const encoded = Buffer.from(mermaidCode).toString("base64url");
    const url = `https://mermaid.ink/img/${encoded}`;

    const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (response.ok) {
      const buffer = Buffer.from(await response.arrayBuffer());
      fs.writeFileSync(outputPath, buffer);
      return outputPath;
    }
  } catch {
    // Mermaid Ink failed, try mmdc
  }

  // Fallback: try local mmdc if available
  try {
    const { execSync } = await import("child_process");
    const tmpInput = outputPath.replace(/\.png$/, ".mmd");
    fs.writeFileSync(tmpInput, mermaidCode);
    execSync(`npx -y @mermaid-js/mermaid-cli mmdc -i "${tmpInput}" -o "${outputPath}" -b transparent`, {
      timeout: 30000,
      stdio: "pipe",
    });
    fs.unlinkSync(tmpInput);
    return outputPath;
  } catch {
    // mmdc not available either — save as text fallback
    fs.writeFileSync(outputPath.replace(/\.png$/, ".mmd"), mermaidCode);
    throw new Error("Could not render Mermaid diagram (API and mmdc both failed)");
  }
}

export function generateArchitectureDiagram(
  components: Array<{ name: string; description: string; path: string }>,
  dependencies: string[]
): string {
  const lines: string[] = ["graph TD"];

  // Add component nodes
  for (const comp of components.slice(0, 15)) {
    const id = comp.name.replace(/[^a-zA-Z0-9]/g, "_");
    lines.push(`  ${id}["${comp.name}<br/><small>${comp.description}</small>"]`);
  }

  // Try to infer relationships from paths
  const compIds = components.map((c) => ({
    id: c.name.replace(/[^a-zA-Z0-9]/g, "_"),
    path: c.path,
    name: c.name,
  }));

  // Connect components that share directory prefixes
  for (let i = 0; i < compIds.length; i++) {
    for (let j = i + 1; j < compIds.length; j++) {
      const a = compIds[i];
      const b = compIds[j];
      // If one path is a parent of the other
      if (b.path.startsWith(path.dirname(a.path) + "/") && a.path !== b.path) {
        lines.push(`  ${a.id} --> ${b.id}`);
      }
    }
  }

  // Style
  lines.push(`  classDef default fill:#1a1a2e,stroke:#16213e,color:#e94560`);

  return lines.join("\n");
}
