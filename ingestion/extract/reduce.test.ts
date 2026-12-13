import { describe, expect, it } from "vitest";
import { reduceHtml } from "./reduce";

const page = (body: string) => `<html><head><title>Town Board</title><style>.x{}</style></head><body>${body}</body></html>`;
const filler = "<p>" + "The Town Board is the governing body of the town. ".repeat(12) + "</p>";

describe("reduceHtml", () => {
  it("drops nav/footer/script and keeps headings, list items, table rows, mailto and alt", () => {
    const r = reduceHtml(
      page(`<nav>MENU HOME</nav><script>var a=1</script><h2>Members</h2><ul><li>Jane Doe, Supervisor</li></ul>
      <table><tr><td>John Roe</td><td>Councilman</td></tr></table>
      <a href="mailto:jane@town.gov?subject=x">Email Jane</a><img alt="Photo of Jane"><footer>© 2026</footer>${filler}`),
    );
    expect(r.text).toContain("## Members");
    expect(r.text).toContain("- Jane Doe, Supervisor");
    expect(r.text).toMatch(/John Roe \| Councilman/);
    expect(r.text).toContain("<jane@town.gov>");
    expect(r.text).toContain("[image: Photo of Jane]");
    expect(r.text).not.toMatch(/MENU HOME|var a=1|© 2026/);
    expect(r.needsBrowser).toBe(false);
  });

  it("hash is stable for identical content and differs when it changes", () => {
    const a = reduceHtml(page(filler));
    expect(reduceHtml(page(filler)).hash).toBe(a.hash);
    expect(reduceHtml(page(filler + "<p>new</p>")).hash).not.toBe(a.hash);
  });

  it("flags near-empty (JS-rendered) pages", () => {
    expect(reduceHtml(page('<div id="root"></div>')).needsBrowser).toBe(true);
  });

  it("truncates over the cap", () => {
    const r = reduceHtml(page("<p>" + "word ".repeat(30_000) + "</p>"));
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBeLessThanOrEqual(60_000);
  });
});
