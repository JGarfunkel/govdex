import { describe, expect, it } from "vitest";
import { classifyLink, extractAccountName } from "./classifier";

describe("classifyLink — legend platforms", () => {
  const cases: [string, string, string][] = [
    ["https://bsky.app/profile/townofx.bsky.social", "broadcast", "bluesky"],
    ["https://discord.gg/abc123", "community", "discord"],
    ["https://discord.com/invite/abc123", "community", "discord"],
    ["https://townofx.slack.com/", "community", "slack"],
    ["https://groups.google.com/g/townofx-residents", "community", "email_list"],
    ["https://groups.io/g/townofx", "community", "email_list"],
    ["https://lists.townofx.org/mailman/listinfo/news", "community", "email_list"],
    ["https://townofx.discourse.group/", "community", "forum"],
    ["https://public.govdelivery.com/accounts/NYTOWNX/subscriber/new", "broadcast", "newsletter"],
    ["https://townofx.gov/list.aspx/NotifyMe.aspx", "broadcast", "newsletter"],
    ["https://local.nixle.com/townofx", "broadcast", "sms"],
    ["https://www.facebook.com/groups/townofx", "community", "facebook_group"],
  ];
  it.each(cases)("%s", (url, kind, platform) => {
    expect(classifyLink(url)).toEqual({ kind, platform });
  });

  it("ignores the Bluesky share intent", () => {
    expect(classifyLink("https://bsky.app/intent/compose?text=hi").kind).toBeNull();
  });

  it("takes the Bluesky handle, not 'profile'", () => {
    expect(extractAccountName("https://bsky.app/profile/townofx.bsky.social", "bluesky")).toBe("townofx.bsky.social");
  });
});
