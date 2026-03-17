import puppeteer, { Browser, Page } from "puppeteer";
import fs from "fs";
import path from "path";

export interface TestStep {
  action: "click" | "type" | "assert" | "screenshot" | "wait" | "navigate";
  selector?: string;
  value?: string;
  property?: string;
  contains?: string;
  name?: string;
  url?: string;
  ms?: number;
}

export interface TestResult {
  passed: boolean;
  steps: Array<{
    step: TestStep;
    passed: boolean;
    error?: string;
    screenshotPath?: string;
  }>;
  screenshots: string[];
}

export async function testFeature(
  url: string,
  testSteps: TestStep[],
  outputDir: string
): Promise<TestResult> {
  fs.mkdirSync(outputDir, { recursive: true });

  const browser = await puppeteer.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });

  const results: TestResult = { passed: true, steps: [], screenshots: [] };

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    await page.goto(url, { waitUntil: "networkidle0", timeout: 30000 });
    await new Promise((r) => setTimeout(r, 1000));

    for (let i = 0; i < testSteps.length; i++) {
      const step = testSteps[i];
      const stepResult: TestResult["steps"][number] = { step, passed: true };

      try {
        switch (step.action) {
          case "click":
            if (!step.selector) throw new Error("click requires selector");
            await page.waitForSelector(step.selector, { timeout: 5000 });
            await page.click(step.selector);
            await new Promise((r) => setTimeout(r, 500));
            break;

          case "type":
            if (!step.selector || !step.value) throw new Error("type requires selector and value");
            await page.waitForSelector(step.selector, { timeout: 5000 });
            await page.type(step.selector, step.value);
            break;

          case "assert":
            if (!step.selector) throw new Error("assert requires selector");
            await page.waitForSelector(step.selector, { timeout: 5000 });
            if (step.property && step.contains) {
              const value = await page.$eval(
                step.selector,
                (el, prop) => (el as any)[prop] || el.getAttribute(prop as string) || "",
                step.property
              );
              if (!String(value).includes(step.contains)) {
                throw new Error(`Expected ${step.property} to contain "${step.contains}", got "${value}"`);
              }
            }
            break;

          case "screenshot": {
            const name = step.name || `step-${i}`;
            const screenshotPath = path.join(outputDir, `${name}.png`);
            await page.screenshot({ path: screenshotPath, fullPage: true });
            stepResult.screenshotPath = screenshotPath;
            results.screenshots.push(screenshotPath);
            break;
          }

          case "wait":
            await new Promise((r) => setTimeout(r, step.ms || 1000));
            break;

          case "navigate":
            if (step.url) {
              await page.goto(step.url, { waitUntil: "networkidle0", timeout: 15000 });
            }
            break;
        }
      } catch (err: any) {
        stepResult.passed = false;
        stepResult.error = err.message;
        results.passed = false;

        // Take failure screenshot
        const failPath = path.join(outputDir, `fail-step-${i}.png`);
        try {
          await page.screenshot({ path: failPath, fullPage: true });
          stepResult.screenshotPath = failPath;
          results.screenshots.push(failPath);
        } catch { /* ignore screenshot failure */ }
      }

      results.steps.push(stepResult);
    }
  } finally {
    await browser.close();
  }

  return results;
}

export async function generateTestSteps(
  request: string,
  contextReport: string
): Promise<TestStep[]> {
  const { chat, MODELS } = await import("../llm.js");

  const response = await chat(
    MODELS.coder,
    `You generate Puppeteer test steps for UI features. Given a feature request and the ACTUAL source code of the app, produce test steps as a JSON array.

## NAVIGATION — READ THIS FIRST
The app uses client-side routing (React Router). When the browser loads the app, it opens on the DEFAULT route (usually "/" or "/dashboard").
1. Look at the App.tsx / routing code in the context to find ALL routes and which component each route renders.
2. Determine which page/component contains the feature being tested.
3. If the feature is NOT on the default page, your FIRST step MUST navigate to the correct page. To navigate:
   - Look at the Navbar/sidebar source code for the <a> or <Link> elements
   - Use the exact CSS selector for the link (e.g. "a[href='/tasks']" or use the className from source)
   - Use a "click" action on that link
   - Add a "wait" step (500ms) after navigation for the page to render

## SELECTORS — CRITICAL
Extract CSS selectors DIRECTLY from the provided source code:
- Look at className attributes in JSX/TSX (e.g. className="task-board" → selector ".task-board")
- Look at element types and structure (e.g. <input type="text" → selector "input[type='text']")
- Look at data-testid attributes if present
- NEVER invent or guess selectors — use ONLY what exists in the source code

## STEP FORMAT
Each step: { "action": "click"|"type"|"assert"|"screenshot"|"wait"|"navigate", "selector"?: "CSS selector", "value"?: "text", "property"?: "element property", "contains"?: "expected substring", "name"?: "screenshot name", "ms"?: number }

## RULES
- Always end with a "screenshot" step named "after"
- Keep it to 3-6 steps total
- Respond with ONLY the JSON array, no explanation`,
    [{
      role: "user",
      content: `Feature: ${request}\n\nApp context:\n${contextReport}`,
    }],
    1000
  );

  try {
    let jsonText = response.trim();
    const jsonMatch = jsonText.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
    if (jsonMatch) jsonText = jsonMatch[1].trim();
    return JSON.parse(jsonText);
  } catch {
    // Fallback: just take a screenshot
    return [{ action: "screenshot", name: "after" }];
  }
}
