// "See past winners" must LAND on the winners (Scooter, 23 Dec 2026: "so people can see all the past
// winners"): a real browser opens the Pitch tile on the homepage, clicks the link and reads where the
// winners heading ends up. An href and an id are not enough: the grid fills after the page loads.
// Used by validate:community-site (built files, served in the browser) and first-run (the preview).
import { chromium } from "@playwright/test";

const SIZES = [[1280, 900], [390, 844], [320, 700]];

/** Returns [{ width, ok, detail }]. `serve(route)` answers requests when there is no live site. */
export async function winnersLanding(base, serve) {
  const browser = await chromium.launch();
  const out = [];
  try {
    for (const [width, height] of SIZES) {
      const page = await browser.newPage({ viewport: { width, height } });
      if (serve) await page.route("**/*", serve);
      await page.goto(`${base}/`, { waitUntil: "load" });
      const tile = page.locator('[data-tile="pitch"] .wpc-tile__btn');
      if ((await tile.getAttribute("aria-expanded")) !== "true") await tile.click();
      await page.getByRole("link", { name: "See past winners" }).click();
      await page.waitForURL("**/pitch#winners");
      await page.locator("#winner-grid .wpc-card").first().waitFor({ timeout: 10000 }).catch(() => {});
      await page.waitForTimeout(800);
      const seen = await page.evaluate(() => ({
        top: Math.round(document.querySelector("#winners h2").getBoundingClientRect().top),
        cards: document.querySelectorAll("#winner-grid .wpc-card").length,
      }));
      out.push({ width, ok: seen.cards > 0 && seen.top >= 0 && seen.top <= 200, detail: `heading ${seen.top}px down, ${seen.cards} winner cards` });
      await page.close();
    }
  } finally {
    await browser.close();
  }
  return out;
}
