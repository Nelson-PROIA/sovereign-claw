import puppeteer from "puppeteer";
import path from "path";
import fs from "fs";

export async function takeScreenshot(
  url: string,
  outputDir: string,
  filename: string
): Promise<string> {
  fs.mkdirSync(outputDir, { recursive: true });
  const outputPath = path.join(outputDir, filename);

  const browser = await puppeteer.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    await page.goto(url, { waitUntil: "networkidle0", timeout: 30000 });
    // Extra wait for any animations
    await new Promise((r) => setTimeout(r, 1000));
    await page.screenshot({ path: outputPath, fullPage: true });
    return outputPath;
  } finally {
    await browser.close();
  }
}

export async function takeScreenshotWithRetry(
  url: string,
  outputDir: string,
  filename: string,
  retries = 3
): Promise<string> {
  for (let i = 0; i < retries; i++) {
    try {
      return await takeScreenshot(url, outputDir, filename);
    } catch (err) {
      if (i === retries - 1) throw err;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw new Error("Screenshot failed after retries");
}
