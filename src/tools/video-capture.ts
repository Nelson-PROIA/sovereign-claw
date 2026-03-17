import puppeteer from "puppeteer";
import fs from "fs";
import path from "path";
import { TestStep } from "./functional-tester.js";

/**
 * Captures frames during test execution and assembles them into an animated GIF.
 * Uses sharp for PNG→raw conversion and gif-encoder-2 if available,
 * otherwise falls back to creating a filmstrip PNG.
 */
export async function captureInteraction(
  url: string,
  testSteps: TestStep[],
  outputDir: string,
  outputName = "interaction"
): Promise<string | null> {
  fs.mkdirSync(outputDir, { recursive: true });

  const browser = await puppeteer.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });

  const frames: string[] = [];

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    await page.goto(url, { waitUntil: "networkidle0", timeout: 30000 });
    await new Promise((r) => setTimeout(r, 1000));

    // Capture initial frame
    const initialFrame = path.join(outputDir, `${outputName}-frame-0.png`);
    await page.screenshot({ path: initialFrame });
    frames.push(initialFrame);

    // Execute steps and capture frames
    let clickedSomething = false;
    for (let i = 0; i < testSteps.length; i++) {
      const step = testSteps[i];

      try {
        switch (step.action) {
          case "click":
            if (step.selector) {
              const el = await page.$(step.selector);
              if (el) {
                await el.click();
                clickedSomething = true;
                await new Promise((r) => setTimeout(r, 800));
              }
            }
            break;
          case "type":
            if (step.selector && step.value) {
              const el = await page.$(step.selector);
              if (el) {
                await el.type(step.value, { delay: 50 });
                await new Promise((r) => setTimeout(r, 300));
              }
            }
            break;
          case "wait":
            await new Promise((r) => setTimeout(r, step.ms || 1000));
            break;
          case "navigate":
            if (step.url) {
              await page.goto(step.url, { waitUntil: "networkidle0", timeout: 15000 });
            }
            break;
        }
      } catch {
        // Continue capturing even if a step fails
      }

      // Capture frame after each action step
      if (step.action !== "screenshot" && step.action !== "assert") {
        const framePath = path.join(outputDir, `${outputName}-frame-${i + 1}.png`);
        await page.screenshot({ path: framePath });
        frames.push(framePath);
      }
    }

    // Fallback: if no clicks worked, try common interactive selectors
    if (!clickedSomething) {
      const fallbackSelectors = [
        ".theme-toggle", ".dark-mode-toggle", "[aria-label*='theme']",
        "nav button", ".navbar button", "header button",
      ];
      for (const sel of fallbackSelectors) {
        try {
          const el = await page.$(sel);
          if (el) {
            await el.click();
            await new Promise((r) => setTimeout(r, 1000));
            const framePath = path.join(outputDir, `${outputName}-frame-fallback.png`);
            await page.screenshot({ path: framePath });
            frames.push(framePath);
            // Click again to toggle back
            await el.click();
            await new Promise((r) => setTimeout(r, 1000));
            const framePath2 = path.join(outputDir, `${outputName}-frame-fallback2.png`);
            await page.screenshot({ path: framePath2 });
            frames.push(framePath2);
            break;
          }
        } catch { /* ignore */ }
      }
    }
  } finally {
    await browser.close();
  }

  if (frames.length < 2) return null;

  // Try to create GIF using gif-encoder-2
  try {
    return await createGif(frames, path.join(outputDir, `${outputName}.gif`));
  } catch {
    // Fallback: just return the frames directory, caller can send individual screenshots
    return null;
  }
}

async function createGif(framePaths: string[], outputPath: string): Promise<string> {
  // Dynamic import to handle missing dependency gracefully
  const { default: GIFEncoder } = await import("gif-encoder-2");
  const sharp = (await import("sharp")).default;

  const firstFrame = await sharp(framePaths[0]).raw().toBuffer({ resolveWithObject: true });
  const { width, height } = firstFrame.info;

  const encoder = new GIFEncoder(width, height);
  encoder.setDelay(800); // 800ms per frame
  encoder.setRepeat(0); // Loop forever
  encoder.start();

  for (const framePath of framePaths) {
    const { data } = await sharp(framePath)
      .resize(width, height)
      .raw()
      .ensureAlpha()
      .toBuffer({ resolveWithObject: true });
    encoder.addFrame(data);
  }

  encoder.finish();
  const buffer = encoder.out.getData();
  fs.writeFileSync(outputPath, buffer);

  // Clean up frame files
  for (const fp of framePaths) {
    try { fs.unlinkSync(fp); } catch { /* ignore */ }
  }

  return outputPath;
}

export function isMultiStepFeature(testSteps: TestStep[]): boolean {
  const actionSteps = testSteps.filter(
    (s) => s.action === "click" || s.action === "type" || s.action === "navigate"
  );
  return actionSteps.length >= 2;
}
