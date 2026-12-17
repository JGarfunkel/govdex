import { describe, expect, it } from "vitest";
import { runCascade, findDepartmentsHubLink, isDepartmentsHubText } from "./cascade";

describe("runCascade — anchor text", () => {
  it("drops a generic CTA and keeps the card's own title, rather than concatenating both", async () => {
    const html = `
      <a href="/boards-and-committees/affordable-housing-board" class="full-link-div w-inline-block">
        <div style="background-image:url(&quot;https://example.com/photo.jpeg&quot;)" class="image-dvi-in-card"></div>
        <div class="text-button">Learn More</div>
        <div class="div-block-4"><div class="collection-card-title">Affordable Housing Board</div></div>
      </a>
    `;
    const hits = await runCascade("https://example.gov/boards-and-committees", html);
    expect(hits).toHaveLength(1);
    expect(hits[0].text).toBe("Affordable Housing Board");
  });

  it("still returns the plain trimmed text for an ordinary single-text-node anchor", async () => {
    const html = `<a href="/boards/planning-board">Planning Board</a>`;
    const hits = await runCascade("https://example.gov/boards", html);
    expect(hits[0].text).toBe("Planning Board");
  });
});

describe("findDepartmentsHubLink", () => {
  const page = "https://example.gov/";
  const find = (links: string) => findDepartmentsHubLink(page, links);

  it("finds a hub-shaped nav link", () => {
    expect(find(`<a href="/departments">Departments</a>`)).toBe("https://example.gov/departments");
    expect(find(`<a href="/d">Town Departments</a>`)).toBe("https://example.gov/d");
    expect(find(`<a href="/d">Departments &amp; Agencies</a>`)).toBe("https://example.gov/d");
    expect(find(`<a href="/d"> Departments and Offices </a>`)).toBe("https://example.gov/d");
  });

  it("skips leaf links that merely mention a department word, taking the real hub after them", () => {
    const html = `<a href="/police">Police Department</a><a href="/dir">Department Directory</a><a href="/hours">Office Hours</a><a href="/departments">Departments</a>`;
    expect(find(html)).toBe("https://example.gov/departments");
  });

  it("returns null when there is no hub link", () => {
    expect(find(`<a href="/police">Police Department</a><a href="/s">Services</a>`)).toBeNull();
  });
});

describe("isDepartmentsHubText", () => {
  it("is true for hub labels only, never a boards hub or a single department", () => {
    expect(isDepartmentsHubText("Departments")).toBe(true);
    expect(isDepartmentsHubText("Departments & Agencies")).toBe(true);
    expect(isDepartmentsHubText("Boards & Committees")).toBe(false);
    expect(isDepartmentsHubText("Highway Department")).toBe(false);
    expect(isDepartmentsHubText(null)).toBe(false);
  });
});
